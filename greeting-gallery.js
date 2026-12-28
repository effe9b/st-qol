/** Key in the character card (`data.extensions`) and in the chat metadata. */
const MODULE_NAME = 'greeting_gallery';
const BACKDROP_CLASS = 'greeting-gallery-backdrop-shown';
const CHAT_HIDDEN_CLASS = 'greeting-gallery-chat-hidden';
/** How far to scroll over the image until the chat appears, in pixels */
const REVEAL_DISTANCE = 40;
/** Scrolling in these does not count */
const SCROLL_IGNORED = '#top-bar, #top-settings-holder, .drawer-content, #form_sheld, #options, .options-content, dialog, .popup, #greeting_gallery';
const IMAGE_PATTERNS = [
    /<img\b[^>]*?\bsrc\s*=\s*["']([^"']+)["']/i,
    /!\[[^\]]*\]\(\s*<?([^\s)>]+)/,
    /(https?:\/\/[^\s"'<>()]+\.(?:png|jpe?g|gif|webp|avif))/i,
];
const SNIPPET_LENGTH = 160;

/** @typedef {{ index: number, text: string, hash: string, url: string }} Greeting `index` is the swipe of the first message */
/** @typedef {{ hash: string, index: number, url: string }} SavedImage */

/** @type {HTMLElement|null} */
let gallery = null;
let editing = false;
let activated = false;
/** @type {{ x: number, y: number }|null} Where the finger touched the image */
let touchStart = null;
let wheelDistance = 0;

const getContext = () => SillyTavern.getContext();

/** @returns {object|null} The open character, or null in groups and without a character */
function getCharacter() {
    const { characters, characterId, groupId } = getContext();
    return groupId ? null : characters[characterId] ?? null;
}

/** @returns {boolean} Whether the open chat only has the character's starting message */
function isUnstartedChat() {
    const { chat } = getContext();
    return Boolean(getCharacter()) && chat.length === 1 && !chat[0].is_user && !chat[0].is_system;
}

function isUsableUrl(url) {
    return /^https?:\/\//i.test(url) || /^\/(?!\/)/.test(url);
}

/** Mirrors the "Ext. Media" rule of the chat, because card images can come from strangers. */
function isAllowed(url) {
    if (new URL(url, location.origin).origin === location.origin) return true;
    const { powerUserSettings } = getContext();
    const avatar = getCharacter()?.avatar;
    if (powerUserSettings.external_media_allowed_overrides.includes(avatar)) return true;
    if (powerUserSettings.external_media_forbidden_overrides.includes(avatar)) return false;
    return !powerUserSettings.forbid_external_media;
}

function hashText(text) {
    let hash = 5381;
    for (let i = 0; i < text.length; i++) hash = (Math.imul(hash, 33) ^ text.charCodeAt(i)) >>> 0;
    return hash.toString(36);
}

function findImage(text) {
    for (const pattern of IMAGE_PATTERNS) {
        const url = pattern.exec(text)?.[1]?.replaceAll('&amp;', '&');
        if (url && isUsableUrl(url)) return url;
    }
    return '';
}

/** @returns {SavedImage[]} */
function getSavedImages() {
    const images = getCharacter()?.data?.extensions?.[MODULE_NAME]?.images;
    return Array.isArray(images) ? images.filter(x => typeof x?.url === 'string' && isUsableUrl(x.url)) : [];
}

/**
 * Lists the starting messages of the open chat. Images are matched by the text of the greeting, so they
 * survive reordering, and by position when the text was edited.
 * @returns {Greeting[]}
 */
function getGreetings() {
    const { chat, substituteParams } = getContext();
    const message = chat[0];
    const texts = message.swipes?.length ? message.swipes : [message.mes];
    const hashes = texts.map(hashText);
    const saved = getSavedImages();
    return texts.map((text, index) => {
        const image = saved.find(x => x.hash === hashes[index])
            ?? saved.find(x => x.index === index && !hashes.includes(x.hash));
        return { index, text, hash: hashes[index], url: image?.url ?? findImage(substituteParams(text)) };
    });
}

/** Plain text preview. DOMParser documents don't load images or run scripts. */
function getSnippet(text) {
    const withoutImages = getContext().substituteParams(text).replace(/!\[[^\]]*\]\([^)]*\)/g, '');
    const { body } = new DOMParser().parseFromString(withoutImages, 'text/html');
    body.querySelectorAll('style, script').forEach(x => x.remove());
    const plain = body.textContent.replace(/https?:\/\/\S+/g, '').replace(/[*_`#~>|]+/g, '').replace(/\s+/g, ' ').trim();
    return plain.length > SNIPPET_LENGTH ? `${plain.slice(0, SNIPPET_LENGTH).trimEnd()}…` : plain;
}

function createElement(tag, className, text = '') {
    const element = document.createElement(tag);
    element.className = className;
    element.textContent = text;
    return element;
}

function createIconButton(icon, title, onClick) {
    const button = createElement('button', `greeting-gallery-icon fa-solid ${icon}`);
    button.type = 'button';
    button.title = title;
    button.setAttribute('aria-label', title);
    button.addEventListener('click', onClick);
    return button;
}

/* Backdrop */

function hideBackdrop() {
    document.body.classList.remove(BACKDROP_CLASS);
    document.getElementById('greeting_gallery_hidden_image')?.remove();
    const backdrop = document.getElementById('greeting_gallery_backdrop');
    if (!backdrop) return;
    backdrop.removeAttribute('id');
    backdrop.classList.add('leaving');
    setTimeout(() => backdrop.remove(), 400);
}

/** Shows the image of the selected greeting while the chat is unstarted, and removes it otherwise. */
function updateBackdrop() {
    const greeting = isUnstartedChat() ? getGreetings()[getContext().chat[0].swipe_id ?? 0] : null;
    if (!greeting?.url || !isAllowed(greeting.url)) {
        revealChat();
        return hideBackdrop();
    }

    const current = document.getElementById('greeting_gallery_backdrop');
    if (current?.getAttribute('src') === greeting.url) return;
    hideBackdrop();

    const image = document.createElement('img');
    image.id = 'greeting_gallery_backdrop';
    image.className = 'greeting-gallery-backdrop';
    image.alt = '';
    image.addEventListener('error', () => {
        if (!image.id) return;
        revealChat();
        hideBackdrop();
    });
    image.src = greeting.url;
    document.body.append(image);
    document.body.classList.add(BACKDROP_CLASS);

    // The same picture inside the message would be shown twice
    const style = document.createElement('style');
    style.id = 'greeting_gallery_hidden_image';
    style.textContent = `#chat .mes_text img[src="${CSS.escape(greeting.url)}"] { display: none; }`;
    document.head.append(style);

    scrollToStart();
}

/** The core scrolls new chats to the end, partly with a delay. */
function scrollToStart() {
    const scroll = () => {
        if (document.body.classList.contains(BACKDROP_CLASS)) document.getElementById('chat').scrollTop = 0;
    };
    requestAnimationFrame(scroll);
    setTimeout(scroll, 400);
}

/** Shows only the image. The chat appears when the user scrolls. */
function hideChat() {
    touchStart = null;
    wheelDistance = 0;
    document.body.classList.add(CHAT_HIDDEN_CLASS);
}

function revealChat() {
    document.body.classList.remove(CHAT_HIDDEN_CLASS);
}

/** @returns {boolean} Whether the event is on the image while the chat is hidden */
function isOnImage(event) {
    const { classList } = document.body;
    return classList.contains(CHAT_HIDDEN_CLASS) && classList.contains(BACKDROP_CLASS) && !gallery
        && !(event.target instanceof Element && event.target.closest(SCROLL_IGNORED));
}

function onTouchStart(event) {
    const { clientX: x, clientY: y } = event.touches[0];
    touchStart = event.touches.length === 1 && isOnImage(event) ? { x, y } : null;
}

function onTouchMove(event) {
    if (!touchStart || !isOnImage(event)) return;
    const x = Math.abs(event.touches[0].clientX - touchStart.x);
    const y = Math.abs(event.touches[0].clientY - touchStart.y);
    if (y >= REVEAL_DISTANCE && y > x) revealChat();
}

function onWheel(event) {
    if (!isOnImage(event)) return;
    wheelDistance += Math.abs(event.deltaY);
    if (wheelDistance >= REVEAL_DISTANCE) revealChat();
}

/* Gallery */

function closeGallery() {
    gallery?.remove();
    gallery = null;
    editing = false;
}

function markPicked() {
    const { chatMetadata, saveMetadataDebounced } = getContext();
    chatMetadata[MODULE_NAME] = { picked: true };
    saveMetadataDebounced();
}

function dismissGallery() {
    markPicked();
    closeGallery();
    hideChat();
    updateBackdrop();
}

/** @param {Greeting} greeting */
async function pickGreeting(greeting) {
    const { chat, swipe } = getContext();
    const current = chat[0].swipe_id ?? 0;
    if (greeting.index !== current) {
        if (swipe.state() !== 'none') return;
        await swipe.to(null, greeting.index > current ? 'right' : 'left', {
            source: 'swipe_picker',
            forceMesId: 0,
            forceSwipeId: greeting.index,
            forceDuration: 0,
        });
    }
    dismissGallery();
}

/** @param {Greeting} greeting */
async function editImage(greeting) {
    const { Popup, t, writeExtensionField, characters } = getContext();
    const { avatar } = getCharacter();
    const saved = getSavedImages();
    const own = saved.find(x => x.hash === greeting.hash) ?? saved.find(x => x.url === greeting.url && x.index === greeting.index);

    const input = await Popup.show.input(t`Image URL`, t`Leave empty to use the first image in the message.`, own?.url ?? '', { placeholder: 'https://files.catbox.moe/...' });
    if (typeof input !== 'string') return;
    const url = input.trim();
    if (url && !isUsableUrl(url)) {
        toastr.error(t`The image URL has to start with https://`);
        return;
    }

    const images = saved.filter(x => x !== own);
    if (url) images.push({ hash: greeting.hash, index: greeting.index, url });
    const characterId = characters.findIndex(x => x.avatar === avatar);
    await writeExtensionField(characterId, MODULE_NAME, { images });
    if (gallery) renderGallery();
}

/** @param {Greeting} greeting */
function createTile(greeting) {
    const { t } = getContext();
    const tile = createElement('button', 'greeting-gallery-tile');
    tile.type = 'button';
    const snippet = getSnippet(greeting.text);

    if (greeting.url && isAllowed(greeting.url)) {
        const image = document.createElement('img');
        image.alt = '';
        image.loading = 'lazy';
        image.addEventListener('error', () => {
            image.remove();
            tile.classList.remove('has-image');
        });
        image.src = greeting.url;
        tile.classList.add('has-image');
        tile.append(image);
    }

    tile.append(createElement('span', 'greeting-gallery-number', String(greeting.index + 1)));
    tile.append(createElement('span', 'greeting-gallery-snippet', snippet));
    if (editing) {
        tile.title = t`Set image`;
        tile.append(createElement('span', 'greeting-gallery-badge fa-solid fa-image'));
    }
    tile.addEventListener('click', () => editing ? editImage(greeting) : pickGreeting(greeting));
    return tile;
}

function createBlockedNotice() {
    const { t, eventSource, eventTypes } = getContext();
    const notice = createElement('div', 'greeting-gallery-notice');
    const button = createElement('button', 'menu_button', t`Ext. Media`);
    button.type = 'button';
    button.addEventListener('click', () => {
        eventSource.once(eventTypes.POPUP_CLOSED, () => gallery && renderGallery());
        document.getElementById('character_open_media_overrides').click();
    });
    notice.append(createElement('span', '', t`External images are blocked for this character.`), button);
    return notice;
}

function renderGallery() {
    const { t } = getContext();
    const greetings = getGreetings();
    const scrollTop = gallery.querySelector('.greeting-gallery-grid')?.scrollTop ?? 0;

    const header = createElement('div', 'greeting-gallery-header');
    const editButton = createIconButton('fa-pencil', t`Edit images`, () => {
        editing = !editing;
        renderGallery();
    });
    editButton.classList.toggle('active', editing);
    editButton.setAttribute('aria-pressed', String(editing));
    header.append(
        createElement('h3', '', editing ? t`Select a message to set its image` : getCharacter().name),
        editButton,
        createIconButton('fa-xmark', t`Close`, dismissGallery),
    );

    const grid = createElement('div', 'greeting-gallery-grid');
    grid.append(...greetings.map(createTile));

    gallery.replaceChildren(header);
    gallery.append(grid);
    if (greetings.some(x => x.url && !isAllowed(x.url))) gallery.append(createBlockedNotice());
    grid.scrollTop = scrollTop;
}

function openGallery() {
    closeGallery();
    gallery = createElement('div', '');
    gallery.id = 'greeting_gallery';
    gallery.tabIndex = -1;
    renderGallery();
    document.body.append(gallery);
    gallery.focus();
}

/** On the document, because focus can move out of the gallery while the chat finishes loading. */
function onKeyDown(event) {
    if (['ArrowDown', 'ArrowUp', 'PageDown', 'PageUp', 'End', ' '].includes(event.key) && event.target === document.body && isOnImage(event)) {
        revealChat();
        return;
    }
    if (event.key !== 'Escape' || !gallery || document.querySelector('dialog[open]')) return;
    event.preventDefault();
    event.stopPropagation();
    dismissGallery();
}

function openFromMenu() {
    const { t } = getContext();
    if (isUnstartedChat()) openGallery();
    else toastr.info(t`Start a new chat to select a starting message.`);
}

function onChatChanged() {
    closeGallery();
    hideChat();
    updateBackdrop();
    if (!isUnstartedChat() || getContext().chatMetadata[MODULE_NAME]?.picked) return;
    if (getGreetings().length > 1) openGallery();
}

function onChatProgress() {
    if (!isUnstartedChat()) closeGallery();
    updateBackdrop();
}

export function initGreetingGallery() {
    if (activated) return;
    activated = true;

    const { eventSource, eventTypes, actions, t } = getContext();
    eventSource.on(eventTypes.CHAT_CHANGED, onChatChanged);
    for (const name of ['MESSAGE_SENT', 'MESSAGE_RECEIVED', 'MESSAGE_SWIPED', 'CHARACTER_MESSAGE_RENDERED']) {
        eventSource.on(eventTypes[name], onChatProgress);
    }
    document.addEventListener('keydown', onKeyDown, true);
    document.addEventListener('touchstart', onTouchStart, { capture: true, passive: true });
    document.addEventListener('touchmove', onTouchMove, { capture: true, passive: true });
    document.addEventListener('wheel', onWheel, { capture: true, passive: true });
    actions.register('greeting-gallery:open', {
        place: 'wand',
        label: t`Starting messages`,
        icon: 'fa-images',
        run: openFromMenu,
    });
}

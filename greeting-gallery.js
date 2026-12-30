/** Key in the character card (`data.extensions`) and in the chat metadata. */
const MODULE_NAME = 'greeting_gallery';
const BACKDROP_CLASS = 'greeting-gallery-backdrop-shown';
const CHAT_HIDDEN_CLASS = 'greeting-gallery-chat-hidden';
/** How far to scroll over the image until the chat appears, in pixels */
const REVEAL_DISTANCE = 40;
/** Scrolling in these does not count */
const SCROLL_IGNORED = '#top-bar, #top-settings-holder, .drawer-content, #form_sheld, #group_speakers, #options, .options-content, dialog, .popup, #greeting_gallery';
const IMAGE_PATTERNS = [
    /<img\b[^>]*?\bsrc\s*=\s*["']([^"']+)["']/i,
    /!\[[^\]]*\]\(\s*<?([^\s)>]+)/,
    /(https?:\/\/[^\s"'<>()]+\.(?:png|jpe?g|gif|webp|avif))/i,
];
const SNIPPET_LENGTH = 160;

/** @typedef {{ avatar: string, name: string }} Card */
/** @typedef {{ hash: string, index: number, url: string }} SavedImage */
/** @typedef {{ hash: string, index: number, cards: Card[] }} SavedCards */
/**
 * @typedef {object} Greeting
 * @property {number} index Swipe of the first message
 * @property {string} text
 * @property {string} hash
 * @property {string} url Image to show, or empty
 * @property {Card[]} cards Required cards
 * @property {SavedImage} [savedImage]
 * @property {SavedCards} [savedCards]
 */

/** @type {HTMLElement|null} */
let gallery = null;
let editing = false;
let isCreatingGroup = false;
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

/** @returns {boolean} Whether the open chat is a group chat from a greeting, without other messages */
function isUnstartedGroupChat() {
    const { chat, chatMetadata, groupId } = getContext();
    return Boolean(groupId && chatMetadata[MODULE_NAME]) && chat.length === 1 && !chat[0].is_user;
}

function isUsableUrl(url) {
    return /^https?:\/\//i.test(url) || /^\/(?!\/)/.test(url);
}

/** Mirrors the "Ext. Media" rule of the chat, because card images can come from strangers. */
function isAllowed(url, avatar = getCharacter()?.avatar) {
    if (new URL(url, location.origin).origin === location.origin) return true;
    const { powerUserSettings } = getContext();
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

/** @returns {{ images: SavedImage[], cards: SavedCards[] }} What the character card has for its greetings */
function getSaved() {
    const { images, cards } = getCharacter()?.data?.extensions?.[MODULE_NAME] ?? {};
    const isCard = x => typeof x?.avatar === 'string' && typeof x?.name === 'string';
    return {
        images: Array.isArray(images) ? images.filter(x => typeof x?.url === 'string' && isUsableUrl(x.url)) : [],
        cards: Array.isArray(cards) ? cards.filter(x => Array.isArray(x?.cards) && x.cards.every(isCard)) : [],
    };
}

/**
 * Lists the starting messages of the open chat. Images and cards are matched by the text of the greeting, so they
 * survive reordering, and by position when the text was edited.
 * @returns {Greeting[]}
 */
function getGreetings() {
    const { chat, substituteParams } = getContext();
    const message = chat[0];
    const texts = message.swipes?.length ? message.swipes : [message.mes];
    const hashes = texts.map(hashText);
    const { images, cards } = getSaved();
    return texts.map((text, index) => {
        const find = list => list.find(x => x.hash === hashes[index])
            ?? list.find(x => x.index === index && !hashes.includes(x.hash));
        const savedImage = find(images);
        const savedCards = find(cards);
        const url = savedImage?.url ?? findImage(substituteParams(text));
        return { index, text, hash: hashes[index], url, cards: savedCards?.cards ?? [], savedImage, savedCards };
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

/** @returns {string} Image of the selected greeting while the chat is unstarted, or empty */
function getBackdropUrl() {
    const { chat, chatMetadata } = getContext();
    if (isUnstartedChat()) {
        const { url } = getGreetings()[chat[0].swipe_id ?? 0] ?? {};
        return url && isAllowed(url) ? url : '';
    }
    // The media setting of the character applies
    const { url, avatar } = chatMetadata[MODULE_NAME] ?? {};
    return isUnstartedGroupChat() && url && isUsableUrl(url) && isAllowed(url, avatar) ? url : '';
}

/** Shows the image of the selected greeting while the chat is unstarted, and removes it otherwise. */
function updateBackdrop() {
    const url = getBackdropUrl();
    if (!url) {
        revealChat();
        return hideBackdrop();
    }

    const current = document.getElementById('greeting_gallery_backdrop');
    if (current?.getAttribute('src') === url) return;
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
    image.src = url;
    document.body.append(image);
    document.body.classList.add(BACKDROP_CLASS);

    // The same picture inside the message would be shown twice
    const style = document.createElement('style');
    style.id = 'greeting_gallery_hidden_image';
    style.textContent = `#chat .mes_text img[src="${CSS.escape(url)}"] { display: none; }`;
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

/**
 * Finds a required card in the library. The file name can differ on other installations, so the name counts more.
 * @param {Card} card
 */
function findCharacter({ avatar, name }) {
    const { characters } = getContext();
    return characters.find(x => x.avatar === avatar && x.name === name)
        ?? characters.find(x => x.name === name)
        ?? characters.find(x => x.avatar === avatar);
}

/** @param {string|undefined} avatar Avatar file, or nothing for a card that is not in the library */
function createAvatar(avatar) {
    if (!avatar) return createElement('span', 'greeting-gallery-avatar fa-solid fa-user-slash');
    const image = document.createElement('img');
    image.className = 'greeting-gallery-avatar';
    image.alt = '';
    image.loading = 'lazy';
    image.src = getContext().getThumbnailUrl('avatar', avatar);
    return image;
}

/**
 * Creates a list of all characters to select from, with the selected ones first.
 * @param {Card[]} cards Selected cards
 * @returns {{ element: HTMLElement, getSelected: () => Card[] }}
 */
function createCardPicker(cards) {
    const { t, characters } = getContext();
    const own = getCharacter().avatar;
    const selected = cards.map(card => ({ card, character: findCharacter(card) }));
    const others = characters
        .filter(x => x.avatar !== own && !selected.some(({ character }) => character === x))
        .map(character => ({ card: { avatar: character.avatar, name: character.name }, character }))
        .sort((a, b) => a.card.name.localeCompare(b.card.name));

    const list = createElement('div', 'greeting-gallery-cards-list');
    const rows = [...selected, ...others].map(({ card, character }, index) => {
        const row = createElement('label', 'greeting-gallery-card-row');
        const checkbox = document.createElement('input');
        checkbox.type = 'checkbox';
        checkbox.checked = index < selected.length;
        row.append(checkbox, createAvatar(character?.avatar), createElement('span', 'greeting-gallery-card-name', card.name));
        if (!character) row.append(createElement('small', '', t`Not found`));
        list.append(row);
        // Keeps the link up to date with the library
        return { row, checkbox, card: character ? { avatar: character.avatar, name: character.name } : card };
    });

    const search = document.createElement('input');
    search.type = 'search';
    search.className = 'text_pole';
    search.placeholder = t`Search...`;
    search.setAttribute('aria-label', t`Search characters`);
    search.addEventListener('input', () => {
        const query = search.value.trim().toLowerCase();
        for (const { row, card } of rows) row.hidden = !card.name.toLowerCase().includes(query);
    });
    // Enter would save and close the popup
    search.addEventListener('keydown', event => event.key === 'Enter' && event.stopPropagation());

    const element = createElement('div', 'greeting-gallery-cards');
    element.append(search, list);
    return { element, getSelected: () => rows.filter(x => x.checkbox.checked).map(x => x.card) };
}

/** @param {Greeting} greeting */
async function editGreeting(greeting) {
    const { Popup, POPUP_TYPE, POPUP_RESULT, t, writeExtensionField, characters } = getContext();
    const { avatar } = getCharacter();
    const { images, cards } = getSaved();

    const urlInput = document.createElement('input');
    urlInput.type = 'text';
    urlInput.inputMode = 'url';
    urlInput.className = 'text_pole';
    urlInput.name = 'greeting_image';
    urlInput.value = greeting.savedImage?.url ?? '';
    urlInput.placeholder = 'https://files.catbox.moe/...';
    const urlLabel = createElement('label', '', t`Image URL`);
    urlLabel.append(urlInput, createElement('small', '', t`Leave empty to use the first image in the message.`));
    const picker = createCardPicker(greeting.cards);

    const content = createElement('div', 'greeting-gallery-editor');
    content.append(
        createElement('h3', '', t`Starting message ${greeting.index + 1}`),
        urlLabel,
        createElement('div', '', t`Required cards`),
        picker.element,
    );

    const isValid = () => !urlInput.value.trim() || isUsableUrl(urlInput.value.trim());
    const result = await new Popup(content, POPUP_TYPE.CONFIRM, '', {
        okButton: t`Save`,
        cancelButton: t`Cancel`,
        leftAlign: true,
        allowVerticalScrolling: true,
        onClosing: popup => {
            if (popup.result !== POPUP_RESULT.AFFIRMATIVE || isValid()) return true;
            toastr.error(t`The image URL has to start with https://`);
            return false;
        },
    }).show();
    if (result !== POPUP_RESULT.AFFIRMATIVE) return;

    const { hash, index } = greeting;
    const url = urlInput.value.trim();
    const selected = picker.getSelected();
    const newImages = images.filter(x => x !== greeting.savedImage);
    const newCards = cards.filter(x => x !== greeting.savedCards);
    if (url) newImages.push({ hash, index, url });
    if (selected.length) newCards.push({ hash, index, cards: selected });
    const characterId = characters.findIndex(x => x.avatar === avatar);
    await writeExtensionField(characterId, MODULE_NAME, { images: newImages, cards: newCards });
    if (gallery) renderGallery();
}

/** @param {Card[]} cards */
function createRequiredCards(cards) {
    const { t } = getContext();
    const list = createElement('span', 'greeting-gallery-required');
    list.append(createElement('small', '', t`Group chat with`));
    for (const card of cards) {
        const character = findCharacter(card);
        const chip = createElement('span', 'greeting-gallery-chip');
        chip.classList.toggle('missing', !character);
        chip.title = character ? card.name : t`${card.name}: not found`;
        chip.append(createAvatar(character?.avatar), createElement('span', '', card.name));
        list.append(chip);
    }
    return list;
}

/**
 * Opens a new group chat of this character and the required cards, with the greeting as the first message.
 * @param {Greeting} greeting
 */
async function openGroupChat(greeting) {
    const { Popup, t, getThumbnailUrl, humanizedDateTime, substituteParams } = getContext();
    const owner = getCharacter();
    const missing = greeting.cards.filter(x => !findCharacter(x));
    const members = [...new Set([owner, ...greeting.cards.map(findCharacter).filter(Boolean)])];
    if (members.length < 2) {
        toastr.error(t`Required cards not found.`);
        return;
    }
    if (missing.length) {
        const names = document.createElement('span');
        names.textContent = missing.map(x => x.name).join(', ');
        if (!await Popup.show.confirm(t`Open the group chat without the missing cards?`, names.innerHTML)) return;
    }

    const chatId = humanizedDateTime();
    const metadata = { [MODULE_NAME]: { url: greeting.url, avatar: owner.avatar } };
    const message = {
        name: owner.name,
        is_user: false,
        is_system: false,
        send_date: new Date().toISOString(),
        mes: substituteParams(greeting.text),
        original_avatar: owner.avatar,
        force_avatar: getThumbnailUrl('avatar', owner.avatar),
        extra: { gen_id: Date.now() },
    };
    const header = { chat_metadata: metadata, user_name: 'unused', character_name: 'unused' };
    // The chat is saved first, so that no group without its greeting remains after an error
    await post('/api/chats/group/save', { id: chatId, chat: [header, message] });

    const avatars = members.map(x => x.avatar);
    const groupId = await addChatToGroup(avatars, chatId) ?? await createGroup(members, chatId);
    await openGroup(groupId);
}

async function post(url, body) {
    const response = await fetch(url, { method: 'POST', headers: getContext().getRequestHeaders(), body: JSON.stringify(body) });
    if (!response.ok) throw new Error(`${url}: ${response.status}`);
    return response;
}

/**
 * Adds the chat to the group that has exactly these members, to keep its settings such as the reply order.
 * @param {string[]} avatars
 * @param {string} chatId
 * @returns {Promise<string|null>} ID of the group, or null if there is none
 */
async function addChatToGroup(avatars, chatId) {
    const [group] = getContext().groups
        .filter(x => x.members.length === avatars.length && avatars.every(avatar => x.members.includes(avatar)))
        .sort((a, b) => (Number(b.date_last_chat) || 0) - (Number(a.date_last_chat) || 0));
    if (!group) return null;
    await post('/api/groups/edit', { ...group, chats: [...group.chats, chatId], chat_id: chatId });
    group.chats.push(chatId);
    group.chat_id = chatId;
    return group.id;
}

/**
 * The same steps as "Convert to group chat".
 * @param {{ avatar: string, name: string }[]} members
 * @param {string} chatId
 * @param {object} [options] Other settings of the group
 * @returns {Promise<string>} ID of the group
 */
export async function createGroup(members, chatId, options = {}) {
    const { t, groups, getCharacters } = getContext();
    const baseName = t`Group: ${members.map(x => x.name).join(', ')}`;
    let name = baseName;
    for (let i = 2; groups.some(x => x.name === name); i++) name = `${baseName} (${i})`;
    const response = await post('/api/groups/create', {
        name,
        members: members.map(x => x.avatar),
        // Shows the avatars of the members
        avatar_url: 'img/ai4.png',
        chat_id: chatId,
        chats: [chatId],
        ...options,
    });
    const { id } = await response.json();
    await getCharacters();
    return id;
}

/** @param {string} id */
async function openGroup(id) {
    const script = await import('/script.js');
    const { openGroupById } = await import('/scripts/group-chats.js');
    // The core does not open groups while a chat is being saved
    for (let i = 0; script.isChatSaving && i < 100; i++) await new Promise(resolve => setTimeout(resolve, 100));
    closeGallery();
    await openGroupById(id);
    if (getContext().groupId !== id) throw new Error(`Group ${id} did not open`);
    script.setActiveGroup(id);
    getContext().saveSettingsDebounced();
}

/** @param {Greeting} greeting */
async function onGroupClick(greeting) {
    if (isCreatingGroup) return;
    isCreatingGroup = true;
    gallery?.classList.add('opening');
    try {
        await openGroupChat(greeting);
    } catch (error) {
        console.error('[Greeting Gallery]', error);
        toastr.error(getContext().t`Could not open the group chat.`);
    } finally {
        isCreatingGroup = false;
        gallery?.classList.remove('opening');
    }
}

/** @param {Greeting} greeting */
function createPanel(greeting) {
    const { t } = getContext();
    const panel = createElement('div', 'greeting-gallery-panel');
    panel.append(createTile(greeting));
    if (greeting.cards.length && !editing) {
        const button = createElement('button', 'greeting-gallery-solo');
        button.type = 'button';
        button.title = t`Open a chat without the required cards`;
        button.append(createElement('i', 'fa-solid fa-user'), createElement('span', '', t`Solo`));
        button.addEventListener('click', () => pickGreeting(greeting));
        panel.append(button);
    }
    return panel;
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
    const body = createElement('span', 'greeting-gallery-body');
    body.append(createElement('span', 'greeting-gallery-snippet', snippet));
    if (greeting.cards.length) {
        tile.classList.add('has-cards');
        body.append(createRequiredCards(greeting.cards));
    }
    tile.append(body);
    if (editing) {
        tile.title = t`Edit`;
        tile.append(createElement('span', 'greeting-gallery-badge fa-solid fa-pencil'));
    }
    tile.addEventListener('click', () => {
        if (editing) editGreeting(greeting);
        else if (greeting.cards.length) onGroupClick(greeting);
        else pickGreeting(greeting);
    });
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
    const editButton = createIconButton('fa-pencil', t`Edit images and required cards`, () => {
        editing = !editing;
        renderGallery();
    });
    editButton.classList.toggle('active', editing);
    editButton.setAttribute('aria-pressed', String(editing));
    header.append(
        createElement('h3', '', editing ? t`Select a message to edit` : getCharacter().name),
        editButton,
        createIconButton('fa-xmark', t`Close`, dismissGallery),
    );

    const grid = createElement('div', 'greeting-gallery-grid');
    grid.append(...greetings.map(createPanel));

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

/** Opens the gallery if the open chat is new and there is something to select. */
export function showGreetings() {
    if (!gallery && isUnstartedChat() && getGreetings().length > 1) openGallery();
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
    // Shows a streamed reply from its first word
    eventSource.on(eventTypes.STREAM_TOKEN_RECEIVED, () => document.body.classList.contains(BACKDROP_CLASS) && onChatProgress());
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

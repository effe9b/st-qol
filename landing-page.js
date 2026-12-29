/** The start page of SillyTavern, which is added to the chat when nothing is open */
const WELCOME_SELECTOR = '#chat > .welcomePanel';
/** It has a message of the assistant and a hint */
const WELCOME_MESSAGES = 2;
/** Key of the selected view in the account storage */
const VIEW_KEY = 'QoLTweaks_LandingPageView';
const VIEW = { RECENT: 'recent', CHARACTERS: 'characters' };

/**
 * @typedef {object} Entry A character or a group
 * @property {string} key
 * @property {string} name
 * @property {string[]} avatars Avatar files. Groups have one for each member
 * @property {string} [avatar] Avatar file of the character
 * @property {string} [groupId]
 * @property {number} date Time of the last chat
 */
/** @typedef {{ file_name: string, message_count: number, last_mes: string|number, preview_message: string }} ChatFile */

/** @type {HTMLElement|null} */
let page = null;
/** @type {Entry|null} Whose chats are shown */
let selected = null;
/** Whether the user went to the start page of SillyTavern */
let isDismissed = false;
/** With more messages than this, the start page is in use, such as for the output of a command */
let maxMessages = WELCOME_MESSAGES;
/** While a chat opens, the page stays */
let isOpening = false;
let loadCount = 0;
/** What the list was made from, to only redraw it after changes */
let listState = '';
let activated = false;

const getContext = () => SillyTavern.getContext();
const getScript = () => import('/script.js');

/** @returns {string} */
function getView() {
    return getContext().accountStorage.getItem(VIEW_KEY) === VIEW.CHARACTERS ? VIEW.CHARACTERS : VIEW.RECENT;
}

/** @returns {Entry[]} Only characters by name, or characters and groups with the last used ones first */
function getEntries() {
    const { characters, groups } = getContext();
    if (getView() === VIEW.CHARACTERS) {
        return characters
            .map(x => ({ key: x.avatar, name: x.name, avatars: [x.avatar], avatar: x.avatar, date: 0 }))
            .sort((a, b) => a.name.localeCompare(b.name));
    }
    return [
        ...characters.map(x => ({ key: x.avatar, name: x.name, avatars: [x.avatar], avatar: x.avatar, date: Number(x.date_last_chat) || 0 })),
        ...groups.map(x => ({
            key: `group:${x.id}`,
            name: x.name,
            avatars: x.members.filter(avatar => characters.some(y => y.avatar === avatar)).slice(0, 4),
            groupId: x.id,
            date: Number(x.date_last_chat) || 0,
        })),
    ].sort((a, b) => b.date - a.date || a.name.localeCompare(b.name));
}

/* Opening chats */

/**
 * Opens a character or a group with one of its chats. The chat is set before, not opened after the last one: when two
 * chats open in a row, the core skips the sprite of the second one, because the first is still fading in.
 * @param {Entry} entry
 * @param {string} [chatName] Leave empty for the last chat
 * @returns {Promise<boolean>} Whether it is open now
 */
async function openEntry(entry, chatName = '') {
    const { saveSettingsDebounced } = getContext();
    const isOpen = await (entry.groupId ? openGroup(entry.groupId, chatName) : openCharacter(entry.avatar, chatName));
    if (isOpen) saveSettingsDebounced();
    return isOpen;
}

/**
 * @param {string} avatar
 * @param {string} chatName
 */
async function openCharacter(avatar, chatName) {
    const { characters, selectCharacterById } = getContext();
    const { setActiveCharacter, createOrEditCharacter } = await getScript();
    const find = () => characters.findIndex(x => x.avatar === avatar);
    const character = characters[find()];
    if (!character) return false;
    const lastChat = character.chat;
    if (chatName) character.chat = chatName;
    await selectCharacterById(find());
    const { characterId, groupId } = getContext();
    if (groupId || characters[characterId]?.avatar !== avatar) {
        character.chat = lastChat;
        return false;
    }
    setActiveCharacter(avatar);
    // Saves it as the last chat, like the core
    if (chatName && chatName !== lastChat) await createOrEditCharacter(new CustomEvent('newChat'));
    return true;
}

/**
 * @param {string} id
 * @param {string} chatName
 */
async function openGroup(id, chatName) {
    const { openGroupById, editGroup } = await import('/scripts/group-chats.js');
    const { setActiveGroup } = await getScript();
    const group = getContext().groups.find(x => x.id === id);
    if (!group) return false;
    const { chats, chat_id: lastChat } = group;
    if (chatName) {
        if (!chats.includes(chatName)) group.chats = [...chats, chatName];
        group.chat_id = chatName;
    }
    await openGroupById(id);
    if (getContext().groupId !== id) {
        Object.assign(group, { chats, chat_id: lastChat });
        return false;
    }
    setActiveGroup(id);
    if (chatName && chatName !== lastChat) await editGroup(id, true, false);
    return true;
}

/** @param {() => Promise<void>} open */
async function runOpening(open) {
    if (isOpening) return;
    isOpening = true;
    page?.classList.add('opening');
    try {
        await open();
    } catch (error) {
        console.error('[Landing Page]', error);
        toastr.error(getContext().t`Could not open the chat.`);
    } finally {
        isOpening = false;
        page?.classList.remove('opening');
        update();
    }
}

/**
 * @param {Entry} entry
 * @returns {Promise<string>} Name for a new chat, or empty if the last chat is still a new one
 */
async function getNewChatName(entry) {
    const { characters, groups, humanizedDateTime } = getContext();
    const lastChat = entry.groupId
        ? groups.find(x => x.id === entry.groupId)?.chat_id
        : characters.find(x => x.avatar === entry.avatar)?.chat;
    const chats = await fetchChats(entry);
    const isStarted = chats.some(x => x.file_name === lastChat && x.message_count > 1);
    if (!isStarted) return '';
    return entry.groupId ? humanizedDateTime() : `${entry.name} - ${humanizedDateTime()}`;
}

/** @param {Entry} entry */
function startNewChat(entry) {
    return runOpening(async () => {
        if (!await openEntry(entry, await getNewChatName(entry))) return;
        const { showGreetings } = await import('./greeting-gallery.js');
        showGreetings();
    });
}

/**
 * @param {Entry} entry
 * @param {string} fileName
 */
function openChat(entry, fileName) {
    return runOpening(async () => {
        await openEntry(entry, fileName);
    });
}

/**
 * @param {Entry} entry
 * @returns {Promise<ChatFile[]>} The most recent ones first
 */
async function fetchChats({ avatar, groupId }) {
    const { getRequestHeaders, timestampToMoment } = getContext();
    const response = await fetch('/api/chats/search', {
        method: 'POST',
        headers: getRequestHeaders(),
        body: JSON.stringify(groupId ? { query: '', group_id: groupId } : { query: '', avatar_url: avatar }),
    });
    if (!response.ok) throw new Error(`Could not load chats: ${response.status}`);
    const getTime = x => timestampToMoment(x.last_mes).valueOf() || 0;
    return (await response.json()).sort((a, b) => getTime(b) - getTime(a));
}

/* Interface */

function createElement(tag, className, text = '') {
    const element = document.createElement(tag);
    element.className = className;
    element.textContent = text;
    return element;
}

function createButton(className, onClick, ...content) {
    const button = createElement('button', className);
    button.type = 'button';
    button.append(...content);
    button.addEventListener('click', onClick);
    return button;
}

function createIconButton(icon, title, onClick) {
    const button = createButton(`landing-page-icon fa-solid ${icon}`, onClick);
    button.title = title;
    button.setAttribute('aria-label', title);
    return button;
}

/** @returns {string} Such as "2 days ago", or empty if there is no date */
function formatDate(timestamp) {
    const date = timestamp ? getContext().timestampToMoment(timestamp) : null;
    return date?.isValid() ? date.fromNow() : '';
}

/** @param {Entry} entry */
function createPicture({ avatars }) {
    const picture = createElement('span', 'landing-page-picture');
    picture.dataset.count = String(avatars.length);
    for (const avatar of avatars) {
        const image = document.createElement('img');
        image.alt = '';
        image.loading = 'lazy';
        image.decoding = 'async';
        image.src = `/characters/${encodeURIComponent(avatar)}`;
        picture.append(image);
    }
    if (!avatars.length) picture.append(createElement('i', 'fa-solid fa-user-slash'));
    return picture;
}

/** @param {Entry} entry */
function createTile(entry) {
    const caption = createElement('span', 'landing-page-caption');
    caption.append(createElement('strong', '', entry.name), createElement('small', '', formatDate(entry.date)));
    const tile = createButton('landing-page-tile', () => select(entry), createPicture(entry), caption);
    if (entry.groupId) tile.append(createElement('i', 'landing-page-badge fa-solid fa-users'));
    tile.dataset.name = entry.name.toLowerCase();
    return tile;
}

function createListView() {
    const { t } = getContext();
    const header = createElement('div', 'landing-page-header');
    const logo = document.createElement('img');
    logo.src = 'img/logo.png';
    logo.alt = '';
    const version = document.querySelector(`${WELCOME_SELECTOR} .welcomeHeaderVersionDisplay`)?.textContent ?? 'SillyTavern';
    header.append(logo, createElement('span', 'landing-page-version', version), createIconButton('fa-house', t`Start page of SillyTavern`, () => {
        isDismissed = true;
        update();
    }));

    const search = document.createElement('input');
    search.type = 'search';
    search.className = 'text_pole';
    search.placeholder = t`Search...`;
    search.setAttribute('aria-label', t`Search characters`);
    const grid = createElement('div', 'landing-page-grid');
    search.addEventListener('input', () => filterTiles(grid, search.value));

    const view = createElement('div', 'landing-page-list');
    view.append(header, createViewButtons(), search, grid);
    return view;
}

function createViewButtons() {
    const { t, accountStorage } = getContext();
    const container = createElement('div', 'landing-page-views');
    const buttons = [[VIEW.RECENT, t`Recent`], [VIEW.CHARACTERS, t`Characters`]].map(([view, label]) => {
        const button = createButton('', () => {
            accountStorage.setItem(VIEW_KEY, view);
            showSelected();
            renderTiles();
            page.querySelector('.landing-page-grid').scrollTop = 0;
        }, label);
        return { view, button };
    });
    const showSelected = () => buttons.forEach(({ view, button }) => button.setAttribute('aria-pressed', String(view === getView())));
    showSelected();
    container.append(...buttons.map(x => x.button));
    return container;
}

function filterTiles(grid, value) {
    const query = value.trim().toLowerCase();
    for (const tile of grid.querySelectorAll('.landing-page-tile')) tile.hidden = !tile.dataset.name.includes(query);
}

function renderTiles() {
    const entries = getEntries();
    const state = JSON.stringify(entries);
    const grid = page.querySelector('.landing-page-grid');
    if (state === listState && grid.childElementCount) return;
    listState = state;
    grid.replaceChildren(...entries.map(createTile));
    if (!entries.length) grid.append(createElement('p', '', getContext().t`No characters found.`));
    filterTiles(grid, page.querySelector('input').value);
}

/** @param {Entry} entry */
async function select(entry) {
    const { t } = getContext();
    selected = entry;
    const header = createElement('div', 'landing-page-header');
    header.append(createIconButton('fa-arrow-left', t`Back`, goBack), createElement('h3', '', entry.name));
    const newChat = createButton('landing-page-new', () => startNewChat(entry), createElement('i', 'fa-solid fa-plus'), createElement('span', '', t`New chat`));
    const intro = createElement('div', 'landing-page-intro');
    intro.append(createPicture(entry), newChat);
    const list = createElement('div', 'landing-page-chats');
    list.append(createElement('i', 'fa-solid fa-spinner fa-spin'));
    const details = createElement('div', 'landing-page-details');
    details.append(header, intro, createElement('h4', '', t`Chats`), list);
    page.querySelector('.landing-page-details')?.remove();
    page.append(details);
    // Hidden, not removed, to keep the scroll position and the search
    page.classList.add('has-details');

    const loadId = ++loadCount;
    try {
        const chats = await fetchChats(entry);
        if (loadId !== loadCount) return;
        list.replaceChildren(...chats.map(x => createChatRow(entry, x)));
        if (!chats.length) list.append(createElement('p', '', t`No chats found.`));
    } catch (error) {
        console.error('[Landing Page]', error);
        if (loadId === loadCount) list.replaceChildren(createElement('p', '', t`Could not load the chats.`));
    }
}

/**
 * @param {Entry} entry
 * @param {ChatFile} chat
 */
function createChatRow(entry, chat) {
    const info = createElement('span', 'landing-page-chat-info');
    const count = createElement('span', '', String(chat.message_count));
    count.prepend(createElement('i', 'fa-solid fa-comment'));
    info.append(createElement('span', '', formatDate(chat.last_mes)), count);
    return createButton('landing-page-chat', () => openChat(entry, chat.file_name),
        info,
        createElement('span', 'landing-page-chat-text', chat.preview_message || getContext().t`No messages`),
        createElement('small', '', chat.file_name),
    );
}

function goBack() {
    loadCount++;
    selected = null;
    page.classList.remove('has-details');
    page.querySelector('.landing-page-details')?.remove();
}

/** Fills the space between the top bar and the chat bar. */
function placePage() {
    if (!page) return;
    const top = document.getElementById('top-bar').getBoundingClientRect().bottom;
    const form = document.getElementById('form_sheld').getBoundingClientRect();
    page.style.top = `${top}px`;
    page.style.left = `${form.left}px`;
    page.style.width = `${form.width}px`;
    page.style.height = `${Math.max(form.top - top, 0)}px`;
}

/** Shows the page while the start page of SillyTavern is open. */
function update() {
    if (isOpening) return;
    const welcome = document.querySelector(WELCOME_SELECTOR);
    if (welcome) addReturnButton(welcome);

    if (!welcome || isDismissed || getContext().chat.length > maxMessages) {
        page?.remove();
        page = null;
        selected = null;
        return;
    }
    if (!page) {
        page = createElement('div', '');
        page.id = 'landing_page';
        page.append(createListView());
        document.body.append(page);
        placePage();
    }
    renderTiles();
}

/** @param {Element} welcome */
function addReturnButton(welcome) {
    if (welcome.querySelector('.landing-page-return')) return;
    const { t } = getContext();
    const button = createButton('landing-page-return menu_button menu_button_icon', () => {
        isDismissed = false;
        maxMessages = Math.max(getContext().chat.length, WELCOME_MESSAGES);
        update();
    }, createElement('i', 'fa-solid fa-address-book'), createElement('span', '', t`Characters`));
    welcome.querySelector('.welcomeShortcuts')?.append(button);
}

export function initLandingPage() {
    const { eventSource, eventTypes, isMobile } = getContext();
    // On computers, the start page of SillyTavern stays
    if (activated || !isMobile()) return;
    activated = true;

    eventSource.on(eventTypes.APP_READY, () => {
        new MutationObserver(update).observe(document.getElementById('chat'), { childList: true });
        new ResizeObserver(placePage).observe(document.getElementById('form_sheld'));
        window.addEventListener('resize', placePage);
        update();
    });
    // Not when the start page is only refreshed, such as after pinning a chat
    eventSource.on(eventTypes.CHAT_CHANGED, () => {
        isDismissed = false;
        maxMessages = WELCOME_MESSAGES;
        update();
    });
    // After characters or groups were added, changed or removed
    eventSource.on(eventTypes.CHARACTER_PAGE_LOADED, () => page && !selected && update());
    document.addEventListener('keydown', event => {
        if (event.key !== 'Escape' || !page || !selected || isOpening || document.querySelector('dialog[open]')) return;
        event.preventDefault();
        event.stopPropagation();
        goBack();
    }, true);
}

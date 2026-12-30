/** The start page of SillyTavern, which is added to the chat when nothing is open */
const WELCOME_SELECTOR = '#chat > .welcomePanel';
/** It has a message of the assistant and a hint */
const WELCOME_MESSAGES = 2;
/** Key of the selected view in the account storage */
const VIEW_KEY = 'QoLTweaks_LandingPageView';
const VIEW = { RECENT: 'recent', CHARACTERS: 'characters' };
/** Key of the filters in the account storage. The character list has its own ones */
const FILTERS_KEY = 'QoLTweaks_LandingPageFilters';
const DEFAULT_SORT = 'name:asc';

/**
 * @typedef {object} Entry A character, a group or a folder
 * @property {string} key
 * @property {string} name
 * @property {string[]} avatars Avatar files. Groups have one for each member
 * @property {string} [avatar] Avatar file of the character
 * @property {string} [groupId]
 * @property {string} [folderId] Tag that is used as a folder
 * @property {number} [count] Number of characters in the folder
 * @property {boolean} [isFolded] Only shown by a search, because the character is in a closed folder
 * @property {number} date Time of the last chat
 */
/** @typedef {''|'selected'|'excluded'} FilterState */
/**
 * @typedef {object} Filters
 * @property {FilterState} favorites
 * @property {FilterState} folders
 * @property {boolean} isGroups Shows groups instead of characters
 * @property {Record<string, FilterState>} tags
 * @property {boolean} isTagListOpen
 * @property {string} sort Field and order of an option of the character list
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
/** @type {{ id: string, scrollTop: number }[]} Open folders, with the scroll position of the list they were opened from */
let folderPath = [];
/** @type {(a: object, b: object, counts?: Map<string, number>) => number} Order of tags, as set by the user */
let compareTags = (a, b) => a.name.localeCompare(b.name);
/** @type {Filters} */
let filters;
/** Keeps the random order until it is selected again */
const randomOrder = new Map();
/** What the list was made from, to only redraw it after changes */
let listState = '';
let activated = false;

const getContext = () => SillyTavern.getContext();
const getScript = () => import('/script.js');

/** @returns {string} */
function getView() {
    return getContext().accountStorage.getItem(VIEW_KEY) === VIEW.CHARACTERS ? VIEW.CHARACTERS : VIEW.RECENT;
}

/** @returns {object[]} Tags that the user made folders. The same setting as in the character list applies. */
function getFolders() {
    const { tags, powerUserSettings } = getContext();
    return powerUserSettings.bogus_folders ? tags.filter(x => x.folder_type === 'OPEN' || x.folder_type === 'CLOSED') : [];
}

/** @returns {Filters} */
function readFilters() {
    let saved = null;
    try {
        saved = JSON.parse(getContext().accountStorage.getItem(FILTERS_KEY));
    } catch (error) {
        console.error('[Landing Page]', error);
    }
    return { favorites: '', folders: '', isGroups: false, tags: {}, isTagListOpen: false, sort: DEFAULT_SORT, ...saved };
}

/** @param {Partial<Filters>} changes */
function setFilters(changes) {
    Object.assign(filters, changes);
    getContext().accountStorage.setItem(FILTERS_KEY, JSON.stringify(filters));
    renderTiles();
}

/**
 * Next state after a tap, in the same order as in the character list
 * @param {FilterState} state
 * @returns {FilterState}
 */
const getNextState = state => state === '' ? 'selected' : state === 'selected' ? 'excluded' : '';

/** @param {{ fav?: boolean|string }} item */
const isFavorite = item => item.fav === true || item.fav === 'true';

/**
 * @param {FilterState} state
 * @param {boolean} value
 */
const matchesState = (state, value) => !state || value === (state === 'selected');

/** @returns {{ selected: string[], excluded: string[] }} Tags that are filtered on. Deleted ones are left out */
function getFilteredTags() {
    const ids = getContext().tags.map(x => x.id).filter(id => filters.tags[id]);
    return { selected: ids.filter(id => filters.tags[id] === 'selected'), excluded: ids.filter(id => filters.tags[id] === 'excluded') };
}

/**
 * Sorts like the character list. The same values are by name.
 * @param {object[]} items Characters or groups
 */
function sortItems(items) {
    const { timestampToMoment } = getContext();
    const [field, order] = filters.sort.split(':');
    const byName = (a, b) => a.name.localeCompare(b.name);
    if (field === 'name' && order !== 'random') return items.sort((a, b) => order === 'desc' ? byName(b, a) : byName(a, b));
    const getValue = item => {
        if (order === 'random') {
            const key = item.avatar ?? item.id;
            if (!randomOrder.has(key)) randomOrder.set(key, Math.random());
            return randomOrder.get(key);
        }
        if (field === 'fav') return Number(isFavorite(item));
        if (field === 'create_date') return timestampToMoment(item.create_date).valueOf() || 0;
        return Number(item[field]) || 0;
    };
    const values = new Map(items.map(x => [x, getValue(x)]));
    return items.sort((a, b) => (values.get(a) - values.get(b)) * (order === 'desc' ? -1 : 1) || byName(a, b));
}

/** @returns {Entry} */
function createCharacterEntry({ avatar, name }, date = 0) {
    return { key: avatar, name, avatars: [avatar], avatar, date };
}

/** @returns {Entry} */
function createGroupEntry({ id, name, members }, date = 0) {
    const { characters } = getContext();
    const avatars = members.filter(avatar => characters.some(x => x.avatar === avatar)).slice(0, 4);
    return { key: `group:${id}`, name, avatars, groupId: id, date };
}

/**
 * Lists the open folder like the character list of the core: characters in a closed folder are only shown inside of it,
 * and characters in an open folder are shown outside too. Groups are only shown by their filter.
 * @returns {Entry[]} Folders, then characters or groups
 */
function getFolderEntries() {
    const { characters, groups, tagMap } = getContext();
    const { selected: selectedTags, excluded: excludedTags } = getFilteredTags();
    const getKey = item => filters.isGroups ? item.id : item.avatar;
    const createEntry = item => filters.isGroups ? createGroupEntry(item) : createCharacterEntry(item);
    const isIn = (item, id) => Boolean(tagMap[getKey(item)]?.includes(id));
    // A folder that is selected as a tag is open as well
    const openIds = [...folderPath.map(x => x.id), ...selectedTags];
    const inside = sortItems((filters.isGroups ? groups : characters).filter(x =>
        openIds.every(id => isIn(x, id)) && !excludedTags.some(id => isIn(x, id)) && matchesState(filters.favorites, isFavorite(x))));

    const others = getFolders().filter(x => !openIds.includes(x.id) && !excludedTags.includes(x.id));
    const closed = others.filter(x => x.folder_type === 'CLOSED');
    const isClosedAway = item => closed.some(x => isIn(item, x.id));
    const members = new Map(others.map(x => [
        x.id,
        inside.filter(item => isIn(item, x.id) && (x.folder_type === 'CLOSED' || !isClosedAway(item))),
    ]));
    const counts = new Map([...members].map(([id, list]) => [id, list.length]));
    const folderEntries = filters.folders === 'excluded' ? [] : others
        // Inside a folder, an open one with the same characters would change nothing
        .filter(x => counts.get(x.id) && !(openIds.length && x.folder_type === 'OPEN' && counts.get(x.id) === inside.length))
        .sort((a, b) => compareTags(a, b, counts))
        .map(x => ({
            key: `folder:${x.id}`,
            name: x.name,
            avatars: members.get(x.id).flatMap(item => createEntry(item).avatars[0] ?? []).slice(0, 4),
            folderId: x.id,
            count: counts.get(x.id),
            date: 0,
        }));
    // Without any folder to show, the characters are shown, like in the character list
    if (filters.folders === 'selected' && folderEntries.length) return folderEntries;
    return [...folderEntries, ...inside.map(x => ({ ...createEntry(x), isFolded: isClosedAway(x) }))];
}

/** @returns {Entry[]} The open folder, or characters and groups with the last used ones first */
function getEntries() {
    if (getView() === VIEW.CHARACTERS) return getFolderEntries();
    const { characters, groups } = getContext();
    return [
        ...characters.map(x => createCharacterEntry(x, Number(x.date_last_chat) || 0)),
        ...groups.map(x => createGroupEntry(x, Number(x.date_last_chat) || 0)),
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
    const { t } = getContext();
    const info = !entry.folderId ? formatDate(entry.date) : entry.count === 1 ? t`1 character` : t`${entry.count} characters`;
    caption.append(createElement('strong', '', entry.name), createElement('small', '', info));
    const open = () => entry.folderId ? openFolder(entry.folderId) : select(entry);
    const tile = createButton('landing-page-tile', open, createPicture(entry), caption);
    if (entry.groupId) tile.append(createElement('i', 'landing-page-badge fa-solid fa-users'));
    if (entry.folderId) {
        tile.classList.add('folder');
        tile.append(createElement('i', 'landing-page-badge fa-solid fa-folder'));
    }
    tile.dataset.folded = String(Boolean(entry.isFolded));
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
    const folder = createElement('div', 'landing-page-header landing-page-folder');
    folder.append(createIconButton('fa-arrow-left', t`Back`, closeFolder), createElement('h3', ''));
    const searchRow = createElement('div', 'landing-page-search');
    searchRow.append(search, createSortSelect());
    view.append(header, createViewButtons(), folder, searchRow, createFilterButtons(), createElement('div', 'landing-page-tags'), grid);
    return view;
}

function createViewButtons() {
    const { t, accountStorage } = getContext();
    const container = createElement('div', 'landing-page-views');
    const buttons = [[VIEW.RECENT, t`Recent`], [VIEW.CHARACTERS, t`Characters`]].map(([view, label]) => {
        const button = createButton('', () => {
            accountStorage.setItem(VIEW_KEY, view);
            showSelected();
            // Also the way back from any folder
            folderPath = [];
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

/** The options of the character list, which are translated already */
function createSortSelect() {
    const select = document.createElement('select');
    select.className = 'text_pole';
    select.title = getContext().t`Characters sorting order`;
    for (const { dataset, textContent, hidden } of document.querySelectorAll('#character_sort_order option')) {
        if (!hidden) select.add(new Option(textContent, `${dataset.field}:${dataset.order}`));
    }
    select.value = filters.sort;
    select.addEventListener('change', () => {
        randomOrder.clear();
        setFilters({ sort: select.value });
        page.querySelector('.landing-page-grid').scrollTop = 0;
    });
    return select;
}

/** The buttons of the character list */
function createFilterButtons() {
    const { t } = getContext();
    const container = createElement('div', 'landing-page-filters');
    const add = (name, icon, title, onClick) => {
        const button = createIconButton(icon, title, onClick);
        button.dataset.filter = name;
        container.append(button);
    };
    add('favorites', 'fa-star', t`Show only favorites`, () => setFilters({ favorites: getNextState(filters.favorites) }));
    add('groups', 'fa-users', t`Show only groups`, () => setFilters({ isGroups: !filters.isGroups }));
    add('folders', 'fa-folder-plus', t`Show only folders`, () => setFilters({ folders: getNextState(filters.folders) }));
    add('manage', 'fa-gear', t`Manage tags`, () => document.querySelector('#rm_characters_block .rm_tag_filter .manageTags')?.dispatchEvent(new MouseEvent('click')));
    add('tags', 'fa-tags', t`Show Tag List`, () => setFilters({ isTagListOpen: !filters.isTagListOpen }));
    add('clear', 'fa-filter-circle-xmark', t`Clear all filters`, () => {
        page.querySelector('input').value = '';
        setFilters({ favorites: '', folders: '', isGroups: false, tags: {} });
    });
    return container;
}

/**
 * @param {HTMLElement} button
 * @param {FilterState} state
 */
function showFilterState(button, state) {
    button.classList.toggle('selected', state === 'selected');
    button.classList.toggle('excluded', state === 'excluded');
    button.setAttribute('aria-pressed', state === 'excluded' ? 'mixed' : String(state === 'selected'));
}

/** Shows the state of the filters, and the tags that characters or groups have. */
function renderFilters() {
    const { tags, tagMap, characters, groups } = getContext();
    const isShown = getView() === VIEW.CHARACTERS;
    const { selected: selectedTags, excluded: excludedTags } = getFilteredTags();
    const isTagFiltered = selectedTags.length + excludedTags.length > 0;
    page.querySelector('.landing-page-search select').hidden = !isShown;
    page.querySelector('.landing-page-filters').hidden = !isShown;
    const getButton = name => page.querySelector(`[data-filter='${name}']`);
    showFilterState(getButton('favorites'), filters.favorites);
    showFilterState(getButton('groups'), filters.isGroups ? 'selected' : '');
    showFilterState(getButton('folders'), filters.folders);
    getButton('folders').hidden = !getContext().powerUserSettings.bogus_folders;
    showFilterState(getButton('tags'), filters.isTagListOpen ? 'selected' : '');
    getButton('tags').classList.toggle('indicator', isTagFiltered);
    getButton('clear').disabled = !(isTagFiltered || filters.favorites || filters.isGroups || filters.folders);

    const list = page.querySelector('.landing-page-tags');
    const usedIds = new Set([...characters.map(x => x.avatar), ...groups.map(x => x.id)].flatMap(key => tagMap[key] ?? []));
    const usedTags = tags.filter(x => usedIds.has(x.id)).sort((a, b) => compareTags(a, b));
    list.hidden = !isShown || !filters.isTagListOpen || !usedTags.length;
    // Only after changes, to keep the scroll position and the focus
    const state = JSON.stringify(usedTags.map(({ id, name, color, color2 }) => [id, name, color, color2]));
    if (list.dataset.state !== state) {
        list.dataset.state = state;
        list.replaceChildren(...usedTags.map(({ id, name, color, color2 }) => {
            const button = createButton('', () => setFilters({ tags: { ...filters.tags, [id]: getNextState(filters.tags[id] ?? '') } }), name);
            button.dataset.tag = id;
            button.style.backgroundColor = color ?? '';
            button.style.color = color2 ?? '';
            return button;
        }));
    }
    for (const button of list.children) showFilterState(button, filters.tags[button.dataset.tag] ?? '');
}

/** @param {string} id */
function openFolder(id) {
    const grid = page.querySelector('.landing-page-grid');
    folderPath.push({ id, scrollTop: grid.scrollTop });
    page.querySelector('input').value = '';
    renderTiles();
    grid.scrollTop = 0;
}

function closeFolder() {
    const { scrollTop } = folderPath.pop();
    page.querySelector('input').value = '';
    renderTiles();
    page.querySelector('.landing-page-grid').scrollTop = scrollTop;
}

/** A search also finds the characters in folders. */
function filterTiles(grid, value) {
    const query = value.trim().toLowerCase();
    for (const tile of grid.querySelectorAll('.landing-page-tile')) {
        tile.hidden = query ? !tile.dataset.name.includes(query) : tile.dataset.folded === 'true';
    }
}

/** Shows the name of the open folder and the way back. */
function renderFolderBar() {
    const folders = getFolders();
    // Folders can be removed or renamed in the meantime
    const end = folderPath.findIndex(x => !folders.some(folder => folder.id === x.id));
    if (end !== -1) folderPath.length = end;
    const bar = page.querySelector('.landing-page-folder');
    bar.hidden = !folderPath.length || getView() !== VIEW.CHARACTERS;
    bar.querySelector('h3').textContent = folderPath.map(x => folders.find(folder => folder.id === x.id).name).join(' / ');
}

function renderTiles() {
    renderFolderBar();
    renderFilters();
    const entries = getEntries();
    const state = JSON.stringify([folderPath.map(x => x.id), entries]);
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
    filters = readFilters();
    import('/scripts/tags.js').then(x => compareTags = x.compareTagsForSort ?? compareTags);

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
        const isInFolder = folderPath.length && getView() === VIEW.CHARACTERS;
        if (event.key !== 'Escape' || !page || !(selected || isInFolder) || isOpening || document.querySelector('dialog[open]')) return;
        event.preventDefault();
        event.stopPropagation();
        if (selected) goBack();
        else closeFolder();
    }, true);
}

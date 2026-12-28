const MODULE_NAME = 'sprite_set_gallery';
const PICKER_ACTION_ID = 'qol-tweaks:sprite-picker';
const ACTIVE_CLASS = 'sprite-set-gallery-active';
/** Expressions that represent a set best, after the fallback expression of the user */
const PREVIEW_LABELS = ['neutral', 'joy'];
const PROBE_BATCH_SIZE = 8;

/** @typedef {{ src: string, fileName: string, title: string }} Sprite */
/** @typedef {{ label: string, sprites: Sprite[] }} SpriteGroup All images of one expression, the main one first */
/** @typedef {{ path: string, name: string, groups: SpriteGroup[] }} SpriteSet `path` is the folder, `name` what is shown */
/** @typedef {{ avatarFile: string, avatar: string, base: string, activePath: string }} Speaker The character whose sprites are managed. `avatar` has no extension */

/** @type {HTMLElement|null} */
let root = null;
/** @type {HTMLElement|null} Panel above the chat bar. While it is open, it contains the gallery. */
let panel = null;
/** @type {Speaker|null} */
let speaker = null;
/** @type {SpriteSet[]} */
let sets = [];
/**
 * What is open: a set, its default expressions, and one expression. Without a set, the list of sets is shown.
 * @type {{ path: string, emotions?: boolean, label: string }}
 */
let view = { path: '', label: '' };
/** @type {WeakMap<Element, Sprite[]>} Images behind each tile */
const tileSprites = new WeakMap();
let isVisible = false;
let needsLoading = true;
let loadCount = 0;
let activated = false;
/** Avatar file of the group member picked by the user. Empty to follow the last speaker. */
let pickedAvatar = '';
/** Whether the server can list subfolders. Unknown until the first request. */
let canListFolders = null;
/** @type {Map<string, { src: string|null, label: string }>} Sprite that each character shows now, by character name */
const shownSprites = new Map();

const getContext = () => SillyTavern.getContext();
/** The exports of the built-in extension. Same URL as the running one, so this is the same module. */
const getExpressionsModule = () => import('/scripts/extensions/expressions/index.js');

/**
 * @returns {{ names: string[], folders: Record<string, string[]>, checked: Record<string, string[]> }}
 * All subfolder names added by the user, and for each character folder, the ones with images and the ones already checked
 */
function getSettings() {
    const { extensionSettings } = getContext();
    const settings = extensionSettings[MODULE_NAME] ??= {};
    settings.names ??= [];
    settings.folders ??= {};
    settings.checked ??= {};
    return settings;
}

function getOverrides() {
    const { extensionSettings } = getContext();
    return Array.isArray(extensionSettings.expressionOverrides) ? extensionSettings.expressionOverrides : [];
}

/**
 * Finds the character the same way as Character Expressions: the last one who spoke.
 * @returns {Speaker|null}
 */
export function findSpeaker() {
    const { chat, characters, characterId, groupId, name2 } = getContext();
    const message = chat.findLast(x => !x.is_user && !x.is_system && x.extra?.type !== 'narrator');
    const avatarFile = groupId
        ? message?.original_avatar ?? characters.find(x => message?.force_avatar?.includes(encodeURIComponent(x.avatar)))?.avatar
        : characters[characterId]?.avatar;
    const base = message?.name ?? (groupId ? '' : name2);
    return avatarFile && base ? createSpeaker(avatarFile, base) : null;
}

/** @returns {Speaker} */
export function createSpeaker(avatarFile, base) {
    const avatar = avatarFile.replace(/\.[^/.]+$/, '');
    const activePath = getOverrides().find(x => x.name === avatar)?.path || base;
    return { avatarFile, avatar, base, activePath };
}

/** @returns {Speaker|null} The picked group member, or else the last speaker */
function findCurrent() {
    const picked = pickedAvatar && getMembers().find(x => x.avatar === pickedAvatar);
    return picked ? createSpeaker(picked.avatar, picked.name) : findSpeaker();
}

/** @returns {{ avatar: string, name: string }[]} Members of the open group, and former members with messages in the chat */
function getMembers() {
    const { chat, characters, groups, groupId } = getContext();
    const group = groupId && groups.find(x => x.id === groupId);
    if (!group) return [];
    const avatars = new Set([...group.members, ...chat.map(x => x.original_avatar)]);
    return [...avatars].map(avatar => characters.find(x => x.avatar === avatar)).filter(Boolean);
}

/* Loading */

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

/**
 * @param {string} path Sprite folder
 * @param {string[]} labels Expressions that can be shown
 * @returns {Promise<SpriteGroup[]>}
 */
export async function fetchGroups(path, labels) {
    const response = await fetch(`/api/sprites/get?name=${encodeURIComponent(path)}`);
    if (!response.ok) throw new Error(`Could not load sprites of ${path}: ${response.status}`);

    /** @type {Map<string, Sprite[]>} */
    const groups = new Map();
    for (const { label, path: src } of await response.json()) {
        if (!labels.includes(label)) continue;
        // The server encodes only these two characters in the path
        const fileName = src.split('/').pop().split('?')[0].replace(/%23|%3F/g, decodeURIComponent);
        const sprite = { src, fileName, title: fileName.replace(/\.[^/.]+$/, '') };
        groups.set(label, [...groups.get(label) ?? [], sprite]);
    }

    return [...groups]
        .map(([label, sprites]) => ({
            label,
            sprites: sprites.sort((a, b) =>
                Number(b.title.toLowerCase() === label) - Number(a.title.toLowerCase() === label) || collator.compare(a.title, b.title)),
        }))
        .sort((a, b) => collator.compare(a.label, b.label));
}

/** @returns {string[]} Subfolder names used by any character */
function getKnownNames() {
    const { names, folders } = getSettings();
    const saved = [...names, ...Object.values(folders).flat()];
    const used = getOverrides().map(x => String(x.path ?? '').split('/')[1]).filter(Boolean);
    return [...new Set([...saved, ...used])];
}

/**
 * Checks which subfolders of a character have images, and remembers them.
 * @param {string} base Character folder
 * @param {string[]} names Subfolder names to check
 * @param {string[]} labels Expressions that can be shown
 * @returns {Promise<string[]>} Names that were found
 */
async function findFolders(base, names, labels) {
    const found = [];
    for (let i = 0; i < names.length; i += PROBE_BATCH_SIZE) {
        const batch = names.slice(i, i + PROBE_BATCH_SIZE);
        const results = await Promise.all(batch.map(name => fetchGroups(`${base}/${name}`, labels)));
        found.push(...batch.filter((_, index) => results[index].length));
    }
    const { folders, checked } = getSettings();
    folders[base] = merge(folders[base], found);
    checked[base] = merge(checked[base], names);
    getContext().saveSettingsDebounced();
    return found;
}

/** @returns {string[]} Both lists without duplicates, sorted */
function merge(first = [], second = []) {
    return [...new Set([...first, ...second])].sort(collator.compare);
}

/**
 * Asks the server for the subfolders with images.
 * @param {string} base Character folder
 * @returns {Promise<string[]|null>} Null if this version of SillyTavern cannot list them
 */
async function listFolders(base) {
    if (canListFolders === false) return null;
    const response = await fetch(`/api/sprites/folders?name=${encodeURIComponent(base)}`);
    if (response.status === 404) {
        canListFolders = false;
        return null;
    }
    if (!response.ok) throw new Error(`Could not list sprite folders of ${base}: ${response.status}`);
    canListFolders = true;
    return (await response.json()).sort(collator.compare);
}

async function load() {
    const loadId = ++loadCount;
    needsLoading = false;
    const current = findCurrent();
    if (current?.avatar !== speaker?.avatar || current?.base !== speaker?.base) view = { path: '', label: '' };
    // Follow a set that was changed elsewhere, such as with /costume
    else if (view.path && current && current.activePath !== speaker.activePath) view = { path: current.activePath, label: '' };
    speaker = current;
    if (!speaker) {
        sets = [];
        return render();
    }

    try {
        const { base, activePath } = speaker;
        const labels = await (await getExpressionsModule()).getExpressionsList();
        let folders = await listFolders(base);
        if (!folders) {
            const { folders: found, checked } = getSettings();
            const unchecked = getKnownNames().filter(x => !checked[base]?.includes(x) && !found[base]?.includes(x));
            if (unchecked.length) await findFolders(base, unchecked, labels);
            folders = getSettings().folders[base] ?? [];
        }

        const paths = new Set([base, ...folders.map(x => `${base}/${x}`), activePath]);
        const loaded = await Promise.all([...paths].map(async path => ({
            path,
            name: path === base ? getContext().t`Main` : path.startsWith(`${base}/`) ? path.slice(base.length + 1) : path,
            groups: await fetchGroups(path, labels),
        })));
        if (loadId !== loadCount) return;
        sets = loaded.filter(x => x.groups.length || x.path === activePath);
    } catch (error) {
        console.error('[Sprite Set Gallery]', error);
        if (loadId !== loadCount) return;
        toastr.error(getContext().t`Could not load the sprite sets.`);
    }
    render();
}

/** Loads now if the panel is on the screen, or as soon as it is. */
function requestLoad() {
    needsLoading = true;
    if (isVisible) load();
}

/* Actions */

/** @param {SpriteSet} set */
function openSet(set) {
    view = { path: set.path, label: '' };
    if (speaker.activePath !== set.path) {
        speaker.activePath = set.path;
        if (isLastSpeaker()) {
            // An empty folder removes the override
            setLastSpeakerFolder(set.path === speaker.base ? '' : set.path);
        } else {
            saveOverride(speaker.avatar, set.path === speaker.base ? '' : set.path);
            const label = shownSprites.get(speaker.base)?.label;
            const group = set.groups.find(x => x.label === label);
            const sprite = group?.sprites[0] ?? getPreview(set);
            if (sprite) showSprite(group?.label ?? set.groups.find(x => x.sprites.includes(sprite)).label, sprite);
        }
    }
    render({ scroll: true });
}

function isLastSpeaker() {
    return findSpeaker()?.avatar === speaker?.avatar;
}

/** The command of Character Expressions, which can only change the last speaker. Updates the settings before it returns. */
function setLastSpeakerFolder(path) {
    getContext().SlashCommandParser.commands['expression-folder-override'].callback({}, path);
}

/**
 * @param {string} avatar Avatar file without extension
 * @param {string} path Sprite folder, or empty to use the main one
 */
function saveOverride(avatar, path) {
    const overrides = getOverrides();
    const index = overrides.findIndex(x => x.name === avatar);
    if (index !== -1) overrides.splice(index, 1);
    if (path) overrides.push({ name: avatar, path });
    getContext().saveSettingsDebounced();
}

/** @param {string} avatarFile */
function pickMember(avatarFile) {
    // Picking the last speaker goes back to following the chat
    pickedAvatar = findSpeaker()?.avatarFile === avatarFile ? '' : avatarFile;
    load();
}

/**
 * Shows the sprite, and closes the panel so that the sprite can be seen.
 * @param {string} label
 * @param {Sprite} sprite
 */
function pickSprite(label, sprite) {
    showSprite(label, sprite);
    closePanel();
}

function openEmotions() {
    view.emotions = true;
    render({ scroll: true });
}

/** @returns {boolean} Whether the user added this expression */
function isCustom(label) {
    return Boolean(getContext().extensionSettings.expressions?.custom?.includes(label));
}

/** @param {SpriteGroup} group */
function openGroup(group) {
    if (group.sprites.length === 1) return pickSprite(group.label, group.sprites[0]);
    view.label = group.label;
    render({ scroll: true });
}

/**
 * @param {string} label
 * @param {Sprite} sprite
 */
async function showSprite(label, sprite) {
    const { sendExpressionCall } = await getExpressionsModule();
    // Without Visual Novel mode in the call, the exact sprite is set for this member in that mode too
    await sendExpressionCall(view.path, label, { force: true, vnMode: false, overrideSpriteFile: sprite.fileName });
}

function goBack() {
    if (view.label) view.label = '';
    else if (view.emotions) view.emotions = false;
    else view.path = '';
    render({ scroll: true });
}

async function addFolders() {
    const { Popup, t } = getContext();
    const { base } = speaker;
    const input = await Popup.show.input(t`Add Sprite Folders`, t`Subfolder names, separated by commas. They are checked for all characters. Leave empty to check all known names again.`, '', { placeholder: 'formal, beach' });
    if (typeof input !== 'string') return;

    const typed = input.split(/[,\n]/).map(x => x.trim().replace(/^[/\\]+|[/\\]+$/g, '')).filter(Boolean);
    const invalid = typed.filter(x => /[/\\]/.test(x));
    const names = [...new Set(typed.length ? typed.filter(x => !invalid.includes(x)) : getKnownNames())];
    const settings = getSettings();
    settings.names = merge(settings.names, names);
    try {
        const labels = await (await getExpressionsModule()).getExpressionsList();
        const found = await findFolders(base, names, labels);
        const missing = typed.filter(x => !found.includes(x));
        if (missing.length) toastr.warning(t`No sprites of ${base} found in: ${missing.join(', ')}`, '', { escapeHtml: true });
        else if (!found.length) toastr.info(t`No sprite folders found.`);
    } catch (error) {
        console.error('[Sprite Set Gallery]', error);
        toastr.error(t`Could not load the sprite sets.`);
    }
    requestLoad();
}

function setFullList(enabled) {
    document.getElementById('expressions_container').classList.toggle(ACTIVE_CLASS, !enabled);
    if (!enabled) return requestLoad();

    // The built-in list can still show another member of the group
    const { base, avatar, activePath } = speaker ?? {};
    if (speaker && $('#image_list').data('name') !== activePath) {
        setLastSpeakerFolder(activePath);
        if (activePath === base) saveOverride(avatar, '');
    }
    render();
}

/** @returns {HTMLElement|null} Avatars to pick a group member from */
function createMemberPicker() {
    const members = getMembers();
    if (members.length < 2) return null;
    const { getThumbnailUrl } = getContext();
    const picker = createElement('div', 'sprite-set-members');
    for (const { avatar, name } of members) {
        const button = createElement('button', 'sprite-set-member');
        button.type = 'button';
        const isActive = avatar === speaker?.avatarFile;
        button.classList.toggle('active', isActive);
        button.setAttribute('aria-pressed', String(isActive));
        const image = document.createElement('img');
        image.alt = '';
        image.src = getThumbnailUrl('avatar', avatar);
        button.append(image, createElement('span', '', name));
        button.addEventListener('click', () => pickMember(avatar));
        picker.append(button);
    }
    return picker;
}

/* Interface */

function createElement(tag, className, text = '') {
    const element = document.createElement(tag);
    element.className = className;
    element.textContent = text;
    return element;
}

function createIconButton(icon, title, onClick) {
    const button = createElement('button', `sprite-set-icon fa-solid ${icon}`);
    button.type = 'button';
    button.title = title;
    button.setAttribute('aria-label', title);
    button.addEventListener('click', onClick);
    return button;
}

/**
 * @param {object} options
 * @param {Sprite} [options.sprite] Preview image
 * @param {Sprite[]} [options.sprites] All images behind the tile. Their number is shown when there is more than one
 * @param {string} options.label
 * @param {boolean} [options.active]
 * @param {() => void} options.onClick
 */
function createTile({ sprites = [], sprite = sprites[0], label, active = false, onClick }) {
    const tile = createElement('button', 'sprite-set-tile');
    tile.type = 'button';
    tile.title = label;
    tile.classList.toggle('active', active);
    tile.setAttribute('aria-pressed', String(active));
    if (sprite) {
        const image = document.createElement('img');
        image.alt = '';
        image.loading = 'lazy';
        image.decoding = 'async';
        image.src = sprite.src;
        tile.append(image);
    }
    tile.append(createElement('span', 'sprite-set-label', label));
    if (sprites.length > 1) tile.append(createElement('span', 'sprite-set-count', String(sprites.length)));
    tileSprites.set(tile, sprites);
    tile.addEventListener('click', onClick);
    return tile;
}

/** @param {{ groups: SpriteGroup[] }} set */
export function getPreview(set) {
    const fallback = getContext().extensionSettings.expressions?.fallback_expression;
    for (const label of [fallback, ...PREVIEW_LABELS]) {
        const group = set.groups.find(x => x.label === label);
        if (group) return group.sprites[0];
    }
    return set.groups[0]?.sprites[0];
}

function render({ scroll = false } = {}) {
    if (!root) return;
    const { t } = getContext();
    // The built-in list stays in the extensions tab
    const isFullList = !panel && !document.getElementById('expressions_container').classList.contains(ACTIVE_CLASS);
    const set = sets.find(x => x.path === view.path);
    const group = set?.groups.find(x => x.label === view.label);
    if (!set) view = { path: '', label: '' };
    else if (!group) view.label = '';

    const header = createElement('div', 'sprite-set-header');
    const grid = createElement('div', 'sprite-set-grid');
    if (isFullList) {
        header.append(createElement('strong', '', t`All sprites`));
    } else if (!set) {
        header.append(createElement('strong', '', t`Sprite sets`));
        if (speaker && !canListFolders) header.append(createIconButton('fa-folder-plus', t`Add sprite folders`, addFolders));
        grid.append(...sets.map(x => createTile({
            sprite: getPreview(x),
            label: x.name,
            sprites: x.groups.flatMap(({ sprites }) => sprites),
            active: x.path === speaker.activePath,
            onClick: () => openSet(x),
        })));
    } else {
        const emotions = set.groups.filter(x => !isCustom(x.label));
        const createGroupTile = (/** @type {SpriteGroup} */ x) => createTile({ sprites: x.sprites, label: x.label, onClick: () => openGroup(x) });
        const title = [set.name, view.emotions && t`emotions`, group?.label].filter(Boolean).join(' / ');
        header.append(createIconButton('fa-arrow-left', t`Back`, goBack), createElement('strong', '', title));

        if (group) {
            grid.append(...group.sprites.map(x => createTile({ sprites: [x], label: x.title, onClick: () => pickSprite(group.label, x) })));
        } else if (view.emotions) {
            grid.append(...emotions.map(createGroupTile));
        } else {
            if (emotions.length) {
                grid.append(createTile({
                    sprite: getPreview({ groups: emotions }),
                    sprites: emotions.flatMap(x => x.sprites),
                    label: t`emotions`,
                    onClick: openEmotions,
                }));
            }
            grid.append(...set.groups.filter(x => isCustom(x.label)).map(createGroupTile));
        }
    }
    if (!isFullList && !grid.childElementCount) grid.append(createElement('small', '', t`No sprites found.`));

    const toggle = createIconButton('fa-list', t`Show all sprites, with upload and delete buttons`, () => setFullList(!isFullList));
    toggle.classList.toggle('active', isFullList);
    toggle.setAttribute('aria-pressed', String(isFullList));
    // The built-in list only works for the last speaker
    if (!panel && (isFullList || isLastSpeaker())) header.append(toggle);
    if (panel) header.append(createIconButton('fa-xmark', t`Close`, closePanel));

    const picker = isFullList ? null : createMemberPicker();
    const pickerScroll = root.querySelector('.sprite-set-members')?.scrollLeft ?? 0;
    root.replaceChildren(...[picker, header, isFullList ? null : grid].filter(Boolean));
    if (picker) picker.scrollLeft = pickerScroll;
    markShownSprite();
    if (scroll && panel) panel.scrollTop = 0;
    else if (scroll && root.getBoundingClientRect().top < 0) root.scrollIntoView({ block: 'start' });
}

/* Panel */

/** Fills the space between the top bar and the chat bar, also when the keyboard opens or the input grows. */
function placePanel() {
    if (!panel) return;
    const top = document.getElementById('top-bar').getBoundingClientRect().bottom;
    const form = document.getElementById('form_sheld').getBoundingClientRect();
    panel.style.top = `${top}px`;
    panel.style.left = `${form.left}px`;
    panel.style.width = `${form.width}px`;
    panel.style.height = `${Math.max(form.top - top, 0)}px`;
}

function updatePanelButton() {
    document.querySelector(`[data-action-id="${PICKER_ACTION_ID}"]`)?.setAttribute('aria-expanded', String(Boolean(panel)));
}

function openPanel() {
    panel = createElement('div', '');
    panel.id = 'sprite_set_panel';
    panel.append(root);
    document.body.append(panel);
    // Closes the keyboard on phones
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    placePanel();
    render();
    updatePanelButton();
}

/** Puts the gallery back into the extensions tab. */
function closePanel() {
    if (!panel) return;
    document.getElementById('image_list').before(root);
    panel.remove();
    panel = null;
    render();
    updatePanelButton();
}

function initPanel() {
    const { actions, t } = getContext();
    actions.register(PICKER_ACTION_ID, {
        place: 'input',
        label: t`Select a sprite`,
        icon: 'fa-masks-theater',
        run: () => panel ? closePanel() : openPanel(),
    });
    updatePanelButton();

    new ResizeObserver(placePanel).observe(document.getElementById('form_sheld'));
    window.addEventListener('resize', placePanel);
    document.addEventListener('keydown', event => {
        if (event.key !== 'Escape' || !panel || document.querySelector('dialog[open]')) return;
        event.preventDefault();
        event.stopPropagation();
        closePanel();
    }, true);
    // The extensions tab needs the gallery back, and the full-screen sprite would be behind the panel
    document.addEventListener('click', event => {
        if (event.target instanceof Element && event.target.closest('#top-settings-holder, [data-action-id="qol-tweaks:sprite-view"]')) closePanel();
    }, true);
}

/** Marks the sprite that is shown now, or the tile it is behind. */
function markShownSprite() {
    if (!root || !view.path) return;
    const shown = shownSprites.get(speaker.base)?.src;
    for (const tile of root.querySelectorAll('.sprite-set-tile')) {
        const isActive = Boolean(shown) && tileSprites.get(tile).some(x => x.src === shown);
        tile.classList.toggle('active', isActive);
        tile.setAttribute('aria-pressed', String(isActive));
    }
}

function onExpressionUpdated({ name, expression, imageSrc }) {
    shownSprites.set(name, { src: imageSrc, label: expression });
    if (!followSpeaker()) markShownSprite();
}

/** In groups, the speaker changes with the messages, unless a member was picked. */
function followSpeaker() {
    const current = findCurrent();
    if (current?.avatar === speaker?.avatar && current?.activePath === speaker?.activePath) return false;
    requestLoad();
    return true;
}

function mount() {
    const list = document.getElementById('image_list');
    if (root || !list) return;
    root = createElement('div', '');
    root.id = 'sprite_set_gallery';
    list.before(root);
    document.getElementById('expressions_container').classList.add(ACTIVE_CLASS);
    render();
    initPanel();

    new IntersectionObserver(entries => {
        isVisible = entries.at(-1).isIntersecting;
        if (!isVisible) return;
        if (needsLoading) load();
        else followSpeaker();
    }).observe(root);
}

export function initSpriteSetGallery() {
    if (activated) return;
    activated = true;

    const { eventSource, eventTypes } = getContext();
    eventSource.on(eventTypes.APP_READY, mount);
    eventSource.on(eventTypes.EXPRESSION_UPDATED, onExpressionUpdated);
    for (const name of ['CHARACTER_MESSAGE_RENDERED', 'MESSAGE_DELETED']) {
        // With a picked member, the list button still depends on who spoke last
        eventSource.on(eventTypes[name], () => followSpeaker() || (pickedAvatar && render()));
    }
    // Members were added or removed
    eventSource.on(eventTypes.GROUP_UPDATED, () => followSpeaker() || render());
    eventSource.on(eventTypes.CHAT_CHANGED, () => {
        closePanel();
        shownSprites.clear();
        pickedAvatar = '';
        view = { path: '', label: '' };
        requestLoad();
    });
}

export function cleanSpriteSetGallery() {
    const { extensionSettings, saveSettingsDebounced } = getContext();
    delete extensionSettings[MODULE_NAME];
    saveSettingsDebounced();
}

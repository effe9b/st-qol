import { createSpeaker, fetchGroups, findSpeaker, getPreview } from './sprite-set-gallery.js';

const MODULE_NAME = 'group_sprites';
/** One in each half of the screen, behind the active sprite */
const SIDES = ['left', 'right'];
/** Size at which images are searched for their visible part, in pixels */
const SAMPLE_SIZE = 100;

/** @typedef {{ avatar: string, folder: string, src: string }} Placed `folder` is the sprite folder, `src` the image */

/** @type {(Placed|null)[]} Who is on each side. Members keep their side as long as they are shown. */
let placed = SIDES.map(() => null);
/** Avatar file of the member with the active sprite. Empty until the first sprite is shown. */
let front = '';
let updateCount = 0;
let activated = false;
/** @type {Map<string, Promise<DOMRect>>} Visible part of each image, from 0 to 1 */
const visibleParts = new Map();

const getContext = () => SillyTavern.getContext();

/** @returns {object|null} The open group, if Character Expressions only shows one of its members: on phones in Visual Novel mode */
function getGroup() {
    const { groups, groupId, isMobile } = getContext();
    if (!groupId || !isMobile() || !document.body.classList.contains('waifuMode')) return null;
    return groups.find(x => x.id === groupId) ?? null;
}

/** @returns {{ avatarFile: string, activePath: string }[]} */
function getMembers(group) {
    const { characters } = getContext();
    return group.members
        .map(avatar => characters.find(x => x.avatar === avatar))
        .filter(Boolean)
        .map(x => createSpeaker(x.avatar, x.name));
}

/** @returns {Record<string, { folder: string, label: string, src: string }>} Last sprite of each member, saved with the chat */
function getLastSprites() {
    return getContext().chatMetadata[MODULE_NAME] ??= {};
}

/** @returns {{ avatarFile: string, activePath: string }[]} Members behind the active one: the last speakers first, then those who did not speak yet */
function getOthers(group) {
    const members = getMembers(group);
    const active = front || findSpeaker()?.avatarFile;
    const spoken = getContext().chat
        .filter(x => !x.is_user && !x.is_system)
        .map(message => members.find(({ avatarFile }) => message.original_avatar === avatarFile
            || message.force_avatar?.includes(encodeURIComponent(avatarFile))))
        .filter(Boolean)
        .reverse();
    const isMuted = x => group.disabled_members?.includes(x.avatarFile);
    const silent = members.filter(x => !isMuted(x));
    return [...new Set([...spoken, ...silent])]
        .filter(x => x.avatarFile !== active && !(group.hideMutedSprites && isMuted(x)));
}

/** @returns {Promise<string>} Last sprite of the member in the current sprite folder, or empty if it has none */
async function getSprite({ avatarFile, activePath }) {
    const last = getLastSprites()[avatarFile];
    if (last?.folder === activePath) return last.src;
    const { getExpressionsList } = await import('/scripts/extensions/expressions/index.js');
    const groups = await fetchGroups(activePath, await getExpressionsList());
    // The same expression in another sprite set
    const sprite = groups.find(x => x.label === last?.label)?.sprites[0] ?? getPreview({ groups });
    if (sprite) getLastSprites()[avatarFile] = { folder: activePath, label: groups.find(x => x.sprites.includes(sprite)).label, src: sprite.src };
    return sprite?.src ?? '';
}

async function update() {
    const updateId = ++updateCount;
    const group = getGroup();
    /** @type {Placed[]} */
    const shown = [];
    if (group) {
        for (const member of getOthers(group)) {
            if (shown.length === SIDES.length) break;
            try {
                const src = await getSprite(member);
                if (src) shown.push({ avatar: member.avatarFile, folder: member.activePath, src });
            } catch (error) {
                console.error('[Group Sprites]', error);
            }
            if (updateId !== updateCount) return;
        }
    }

    const next = placed.map(x => shown.find(({ avatar }) => avatar === x?.avatar) ?? null);
    for (const x of shown.filter(x => !next.includes(x))) next[next.indexOf(null)] = x;
    placed = next;
    render();
}

/* Interface */

function render() {
    // Not there if Character Expressions is disabled
    const wrapper = document.getElementById('expression-wrapper');
    if (!wrapper) return;
    let container = document.getElementById('group_sprites');
    if (!container) {
        container = document.createElement('div');
        container.id = 'group_sprites';
        // With the same z-index, what comes first is behind
        wrapper.before(container);
    }
    SIDES.forEach((side, index) => {
        const current = container.querySelector(`[data-side="${side}"]`);
        const src = placed[index]?.src;
        if (current?.getAttribute('src') === src) return;
        current?.remove();
        if (!src) return;
        const image = document.createElement('img');
        image.alt = '';
        image.dataset.side = side;
        image.dataset.avatar = placed[index].avatar;
        image.addEventListener('load', () => placeImage(image));
        image.addEventListener('error', () => image.remove());
        image.src = src;
        container.append(image);
    });
    placeImages();
}

function placeImages() {
    document.querySelectorAll('#group_sprites img').forEach(placeImage);
}

/**
 * Fits the visible part of the image into its half of the screen, standing on the upper edge of the chat.
 * @param {HTMLImageElement} image
 */
async function placeImage(image) {
    if (!image.naturalWidth) return;
    const part = await getVisiblePart(image);
    const top = document.getElementById('top-bar').getBoundingClientRect().bottom;
    const bottom = document.getElementById('sheld').getBoundingClientRect().top;
    const half = document.documentElement.clientWidth / 2;
    const scale = Math.min(half / (part.width * image.naturalWidth), Math.max(bottom - top, 0) / (part.height * image.naturalHeight));
    const width = image.naturalWidth * scale;
    const height = image.naturalHeight * scale;
    const center = image.dataset.side === 'left' ? half / 2 : half * 1.5;
    image.style.width = `${width}px`;
    image.style.height = `${height}px`;
    image.style.left = `${center - (part.x + part.width / 2) * width}px`;
    image.style.top = `${bottom - part.bottom * height}px`;
    image.classList.add('placed');
}

/** @returns {Promise<DOMRect>} The part of the image that is not transparent, because sprites often have empty space around them */
function getVisiblePart(image) {
    const src = image.getAttribute('src');
    if (!visibleParts.has(src)) visibleParts.set(src, findVisiblePart(image));
    return visibleParts.get(src);
}

async function findVisiblePart(image) {
    const canvas = document.createElement('canvas');
    canvas.width = SAMPLE_SIZE;
    canvas.height = SAMPLE_SIZE;
    const context = canvas.getContext('2d', { willReadFrequently: true });
    context.drawImage(image, 0, 0, SAMPLE_SIZE, SAMPLE_SIZE);
    const { data } = context.getImageData(0, 0, SAMPLE_SIZE, SAMPLE_SIZE);
    let [left, top, right, bottom] = [SAMPLE_SIZE, SAMPLE_SIZE, 0, 0];
    for (let y = 0; y < SAMPLE_SIZE; y++) {
        for (let x = 0; x < SAMPLE_SIZE; x++) {
            if (data[(y * SAMPLE_SIZE + x) * 4 + 3] < 25) continue;
            left = Math.min(left, x);
            top = Math.min(top, y);
            right = Math.max(right, x + 1);
            bottom = Math.max(bottom, y + 1);
        }
    }
    if (right <= left) return new DOMRect(0, 0, 1, 1);
    return new DOMRect(left / SAMPLE_SIZE, top / SAMPLE_SIZE, (right - left) / SAMPLE_SIZE, (bottom - top) / SAMPLE_SIZE);
}

/* Events */

function onExpressionUpdated({ spriteFolderName, expression, imageSrc }) {
    const group = getGroup();
    if (!group) return;
    const matches = getMembers(group).filter(x => x.activePath === spriteFolderName);
    // Members can share a folder
    const member = matches.find(x => x.avatarFile === findSpeaker()?.avatarFile) ?? matches[0];
    if (!member) return;
    front = member.avatarFile;
    if (imageSrc) getLastSprites()[front] = { folder: spriteFolderName, label: expression, src: imageSrc };
    update();
}

export function initGroupSprites() {
    if (activated) return;
    activated = true;

    const { eventSource, eventTypes } = getContext();
    eventSource.on(eventTypes.EXPRESSION_UPDATED, onExpressionUpdated);
    eventSource.on(eventTypes.CHAT_CHANGED, () => {
        front = '';
        placed = SIDES.map(() => null);
        render();
        update();
    });
    for (const name of ['GROUP_UPDATED', 'MESSAGE_DELETED', 'CHARACTER_MESSAGE_RENDERED']) {
        eventSource.on(eventTypes[name], update);
    }

    // Visual Novel mode was switched on or off
    let isVisualNovel = document.body.classList.contains('waifuMode');
    new MutationObserver(() => {
        if (isVisualNovel === document.body.classList.contains('waifuMode')) return;
        isVisualNovel = !isVisualNovel;
        update();
    }).observe(document.body, { attributeFilter: ['class'] });
    window.addEventListener('resize', placeImages);
    new ResizeObserver(placeImages).observe(document.getElementById('sheld'));
}

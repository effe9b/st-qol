import { createSpeaker, fetchGroups, findSpeaker, getPreview } from './sprite-set-gallery.js';

const MODULE_NAME = 'group_sprites';
/** One in each half of the screen, behind the active sprite */
const SIDES = ['left', 'right'];
/** Size at which images are searched for their visible part, in pixels */
const SAMPLE_SIZE = 100;
/** Smaller ones are placeholders, in pixels */
const MIN_ACTIVE_HEIGHT = 150;
/** A finger that moves further is not a tap, in pixels */
const TAP_DISTANCE = 12;
const MIN_ALPHA = 25;

/** @typedef {{ avatar: string, folder: string, src: string }} Placed `folder` is the sprite folder, `src` the image */

/** @typedef {{ part: DOMRect, alpha: Uint8ClampedArray }} Shape `part` is the visible part of an image, from 0 to 1, `alpha` its transparency */

/** @type {(Placed|null)[]} Who is on each side. Members keep their side as long as they are shown. */
let placed = SIDES.map(() => null);
/** Avatar file of the member with the active sprite. Empty until the first sprite is shown. */
let front = '';
let updateCount = 0;
let activated = false;
/** Members on the screen when one was tapped. They stay until the next message. */
let kept = [];
/** @type {{ x: number, y: number }|null} */
let tapStart = null;
/** @type {Map<string, Shape>} */
const shapes = new Map();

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

/** @returns {{ avatarFile: string, activePath: string }[]} Members behind the active one: after a tap, those who were on the screen. Then the last speakers, then those who did not speak yet */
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
    const stay = members.filter(x => kept.includes(x.avatarFile));
    return [...new Set([...stay, ...spoken, ...silent])]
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
 * The box of the active sprite, so that all sprites have the same size.
 * @returns {{ top: number, height: number, isCropped: boolean }} `isCropped` is false if wide images are made smaller to fit
 */
function getActiveBox() {
    const active = [...document.querySelectorAll('#expression-holder img.expression')].at(-1);
    const { top = 0, height = 0 } = active?.getAttribute('src') ? active.getBoundingClientRect() : {};
    if (height > MIN_ACTIVE_HEIGHT) return { top, height, isCropped: getComputedStyle(active).objectFit === 'cover' };
    // Nothing is shown yet: the usual place in Visual Novel mode
    return { top: innerHeight * 0.1, height: innerHeight * 0.9, isCropped: true };
}

/**
 * Shows the image as large as the active sprite, in the middle of its half of the screen. The rest is cropped.
 * @param {HTMLImageElement} image
 */
function placeImage(image) {
    if (!image.naturalWidth) return;
    const { part } = getShape(image);
    const box = getActiveBox();
    const screenWidth = document.documentElement.clientWidth;
    const half = screenWidth / 2;
    const fullScale = box.height / image.naturalHeight;
    const scale = box.isCropped ? fullScale : Math.min(fullScale, screenWidth / image.naturalWidth);
    const width = image.naturalWidth * scale;
    const height = image.naturalHeight * scale;
    const isLeft = image.dataset.side === 'left';
    const left = (isLeft ? half / 2 : half * 1.5) - (part.x + part.width / 2) * width;
    image.style.width = `${width}px`;
    image.style.height = `${height}px`;
    image.style.left = `${left}px`;
    image.style.top = `${box.top + (box.height - height) / 2}px`;
    image.style.clipPath = isLeft
        ? `inset(0 ${Math.max(left + width - half, 0)}px 0 0)`
        : `inset(0 0 0 ${Math.max(half - left, 0)}px)`;
    image.classList.add('placed');
}

/**
 * Finds the part of an image that is not transparent, because sprites often have empty space around them.
 * @param {HTMLImageElement} image Loaded image
 * @returns {Shape}
 */
function getShape(image) {
    const src = image.getAttribute('src');
    if (!shapes.has(src)) shapes.set(src, readShape(image));
    return shapes.get(src);
}

/** @returns {Shape} */
function readShape(image) {
    const canvas = document.createElement('canvas');
    canvas.width = SAMPLE_SIZE;
    canvas.height = SAMPLE_SIZE;
    const context = canvas.getContext('2d', { willReadFrequently: true });
    context.drawImage(image, 0, 0, SAMPLE_SIZE, SAMPLE_SIZE);
    const alpha = context.getImageData(0, 0, SAMPLE_SIZE, SAMPLE_SIZE).data.filter((_, index) => index % 4 === 3);
    let [left, top, right, bottom] = [SAMPLE_SIZE, SAMPLE_SIZE, 0, 0];
    for (let y = 0; y < SAMPLE_SIZE; y++) {
        for (let x = 0; x < SAMPLE_SIZE; x++) {
            if (alpha[y * SAMPLE_SIZE + x] < MIN_ALPHA) continue;
            left = Math.min(left, x);
            top = Math.min(top, y);
            right = Math.max(right, x + 1);
            bottom = Math.max(bottom, y + 1);
        }
    }
    const part = right > left
        ? new DOMRect(left / SAMPLE_SIZE, top / SAMPLE_SIZE, (right - left) / SAMPLE_SIZE, (bottom - top) / SAMPLE_SIZE)
        : new DOMRect(0, 0, 1, 1);
    return { part, alpha };
}

/* Tapping */

/**
 * @param {HTMLImageElement} image
 * @param {number} x Position on the screen
 * @param {number} y
 * @returns {boolean} Whether the image is visible there, and not transparent
 */
function isImageAt(image, x, y) {
    if (!image?.naturalWidth || !image.getAttribute('src')) return false;
    const box = image.getBoundingClientRect();
    if (x < box.left || x >= box.right || y < box.top || y >= box.bottom) return false;
    const scales = [box.width / image.naturalWidth, box.height / image.naturalHeight];
    const scale = getComputedStyle(image).objectFit === 'cover' ? Math.max(...scales) : Math.min(...scales);
    const column = Math.floor(((x - box.left - box.width / 2) / (image.naturalWidth * scale) + 0.5) * SAMPLE_SIZE);
    const row = Math.floor(((y - box.top - box.height / 2) / (image.naturalHeight * scale) + 0.5) * SAMPLE_SIZE);
    if (Math.min(column, row) < 0 || Math.max(column, row) >= SAMPLE_SIZE) return false;
    return getShape(image).alpha[row * SAMPLE_SIZE + column] >= MIN_ALPHA;
}

/** @returns {boolean} Whether the event is on the sprites or the background, and not on a menu or the chat */
function isOnScene({ target, isPrimary }) {
    return isPrimary && target instanceof Element && placed.some(Boolean)
        && (target.matches('html, body, #bg1, #bg_custom') || Boolean(target.closest('#expression-wrapper')))
        && !document.body.classList.contains('sprite-view-active')
        // The tap closes this one
        && !document.querySelector('.drawer-content.openDrawer');
}

function onPointerDown(event) {
    tapStart = isOnScene(event) ? { x: event.clientX, y: event.clientY } : null;
}

function onPointerUp(event) {
    const start = tapStart;
    tapStart = null;
    if (!start || Math.hypot(event.clientX - start.x, event.clientY - start.y) > TAP_DISTANCE) return;

    const { clientX: x, clientY: y } = event;
    // The active sprite covers the others, but its empty parts do not
    if ([...document.querySelectorAll('#expression-holder img.expression')].some(image => isImageAt(image, x, y))) return;
    const side = x < document.documentElement.clientWidth / 2 ? 'left' : 'right';
    const image = document.querySelector(`#group_sprites img[data-side="${side}"]`);
    if (isImageAt(image, x, y)) bringToFront(placed[SIDES.indexOf(side)]);
}

/**
 * Makes this the active sprite. The one that was active takes its place.
 * @param {Placed} member
 */
async function bringToFront({ avatar, folder, src }) {
    const active = front || findSpeaker()?.avatarFile;
    kept = [active, ...placed.map(x => x?.avatar)].filter(Boolean);
    const { sendExpressionCall } = await import('/scripts/extensions/expressions/index.js');
    // The server encodes only these two characters in the path
    const overrideSpriteFile = src.split('/').pop().split('?')[0].replace(/%23|%3F/g, decodeURIComponent);
    await sendExpressionCall(folder, getLastSprites()[avatar].label, { force: true, vnMode: false, overrideSpriteFile });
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
        kept = [];
        placed = SIDES.map(() => null);
        render();
        update();
    });
    for (const name of ['GROUP_UPDATED', 'MESSAGE_DELETED', 'CHARACTER_MESSAGE_RENDERED']) {
        eventSource.on(eventTypes[name], () => {
            kept = [];
            update();
        });
    }

    // Visual Novel mode was switched on or off
    let isVisualNovel = document.body.classList.contains('waifuMode');
    new MutationObserver(() => {
        if (isVisualNovel === document.body.classList.contains('waifuMode')) return;
        isVisualNovel = !isVisualNovel;
        update();
    }).observe(document.body, { attributeFilter: ['class'] });
    window.addEventListener('resize', placeImages);
    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('pointerup', onPointerUp, true);
    document.addEventListener('pointercancel', () => tapStart = null, true);
    new ResizeObserver(placeImages).observe(document.getElementById('sheld'));
}

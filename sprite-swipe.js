import { isFreeArea, queueChange } from './group-sprites.js';
import { fetchGroups } from './sprite-set-gallery.js';

/** Around the start of a swipe, this area is searched for the sprite, in pixels */
const TOUCH_SIZE = 24;
/** Size at which the area is searched, in pixels */
const SAMPLE_SIZE = 8;
const MIN_ALPHA = 25;
/** Until a new sprite is in the page, in milliseconds */
const MAX_CHANGE_TIME = 1000;

let activated = false;

const getContext = () => SillyTavern.getContext();

/** @returns {HTMLImageElement|undefined} The active sprite. While it fades in, it is the last one */
const getActiveImage = () => [...document.querySelectorAll('#expression-holder img.expression')].at(-1);

const getPath = src => src?.split('?')[0];

/**
 * Finds the part of the image under a point, because images are cropped or have empty space to fit their box.
 * @param {HTMLImageElement} image
 * @returns {{ x: number, y: number, scale: number }} Position in the image file, and its size on the screen
 */
function getImagePoint(image, x, y) {
    const { left, top, width, height } = image.getBoundingClientRect();
    const { objectFit, objectPosition } = getComputedStyle(image);
    const scales = [width / image.naturalWidth, height / image.naturalHeight];
    const scale = objectFit === 'cover' ? Math.max(...scales) : Math.min(...scales);
    const [alignX, alignY] = objectPosition.split(' ').map(value => value.endsWith('%') ? parseFloat(value) / 100 : 0.5);
    return {
        x: (x - left - (width - image.naturalWidth * scale) * alignX) / scale,
        y: (y - top - (height - image.naturalHeight * scale) * alignY) / scale,
        scale,
    };
}

/** @returns {boolean} Whether the point is on the image, and not on a transparent part of it */
function isOnImage(image, clientX, clientY) {
    if (!image.naturalWidth) return false;
    const { x, y, scale } = getImagePoint(image, clientX, clientY);
    const size = TOUCH_SIZE / scale;
    const canvas = document.createElement('canvas');
    canvas.width = SAMPLE_SIZE;
    canvas.height = SAMPLE_SIZE;
    const context = canvas.getContext('2d', { willReadFrequently: true });
    context.drawImage(image, x - size / 2, y - size / 2, size, size, 0, 0, SAMPLE_SIZE, SAMPLE_SIZE);
    return context.getImageData(0, 0, SAMPLE_SIZE, SAMPLE_SIZE).data.some((value, i) => i % 4 === 3 && value >= MIN_ALPHA);
}

/** @returns {boolean} Whether a swipe that starts there is for the active sprite */
function isOnActiveSprite(target, x, y) {
    const { groupId, isMobile, getCurrentChatId } = getContext();
    if (!getCurrentChatId() || !isFreeArea(target)) return false;
    // Fills the screen
    if (document.getElementById('sprite_view')) return true;
    // Each member has an own sprite there, and none of them is the active one
    if (groupId && !isMobile() && document.body.classList.contains('waifuMode')) return false;

    const image = getActiveImage();
    if (!image?.checkVisibility({ visibilityProperty: true })) return false;
    // Other members are behind the transparent parts
    if (groupId) return isOnImage(image, x, y);
    const { left, right, top, bottom } = image.getBoundingClientRect();
    return x >= left && x <= right && y >= top && y <= bottom;
}

/**
 * Shows another image of the same expression. After the last one, the first one follows.
 * @param {number} step 1 for the next image, -1 for the previous one
 */
async function changeSprite(step) {
    const image = getActiveImage();
    const folder = image?.dataset.spriteFolderName;
    const path = getPath(image?.getAttribute('src'));
    if (!folder || !path) return;

    const { getExpressionsList, sendExpressionCall } = await import('/scripts/extensions/expressions/index.js');
    const groups = await fetchGroups(folder, await getExpressionsList());
    const isShown = x => getPath(x.src) === path;
    const group = groups.find(x => x.sprites.some(isShown));
    if (!group || group.sprites.length < 2) return;
    const { length } = group.sprites;
    const next = group.sprites[(group.sprites.findIndex(isShown) + step + length) % length];

    // Loaded first, so that it does not fade in empty
    const preload = new Image();
    preload.src = next.src;
    await preload.decode().catch(() => {});
    // Another sprite or chat came in the meantime
    const isUnchanged = () => getPath(getActiveImage()?.getAttribute('src')) === path;
    if (!isUnchanged()) return;
    await sendExpressionCall(folder, group.label, { force: true, vnMode: false, overrideSpriteFile: next.fileName });
    // The call does not wait for the new image, which the next swipe starts from
    for (const start = Date.now(); isUnchanged() && Date.now() - start < MAX_CHANGE_TIME;) {
        await new Promise(resolve => setTimeout(resolve, 50));
    }
}

/** @param {CustomEvent} event Event of the library that the core uses to swipe messages */
function onSwipe(event) {
    const { xStart, yStart } = event.detail;
    if (!isOnActiveSprite(event.target, xStart, yStart)) return;
    // The hidden messages behind a full-screen sprite would be swiped too
    event.stopImmediatePropagation();
    queueChange(() => changeSprite(event.type === 'swiped-right' ? 1 : -1));
}

export function initSpriteSwipe() {
    if (activated) return;
    activated = true;
    window.addEventListener('swiped-right', onSwipe, true);
    window.addEventListener('swiped-left', onSwipe, true);
}

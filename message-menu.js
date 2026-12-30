import { openMenu } from './sheet.js';

/** In milliseconds */
const HOLD_TIME = 450;
/** A finger that moves further scrolls or swipes, in pixels */
const HOLD_DISTANCE = 10;
/** The release of the finger can count as a tap on the menu, in milliseconds */
const RELEASE_TIME = 400;
/** These have their own use of a tap or of holding */
const IGNORED = 'a, button, input, textarea, select, summary, img, video, audio, .avatar, .menu_button, .mes_button, .swipe_left, .swipe_right, .swipes-counter, .interactable, [contenteditable="true"]';
const SELECT_CLASS = 'qol-select-text';

/** @type {{ x: number, y: number, timer: number, message: Element }|null} */
let hold = null;
/** Taps before this time are not for the menu. `Infinity` until the finger is released. */
let ignoreTapsUntil = 0;
let activated = false;

const getContext = () => SillyTavern.getContext();
const isShown = element => Boolean(element) && getComputedStyle(element).display !== 'none';

/** Some buttons of messages react to the release of the pointer, others to the click. */
function press(element) {
    element.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerType: 'touch' }));
    element.click();
}

/** Deletes a message like the button in its editor. */
async function deleteMessage(messageId) {
    const { chat, deleteMessage, powerUserSettings } = getContext();
    const { swipes, swipe_id, is_user } = chat[messageId];
    const askConfirmation = powerUserSettings.confirm_message_delete;
    const canDeleteSwipe = askConfirmation && !is_user && swipes?.length > 1 && messageId === chat.length - 1 && swipe_id !== undefined;
    await deleteMessage(messageId, canDeleteSwipe ? swipe_id : undefined, askConfirmation);
}

function endSelection() {
    const selected = document.querySelector(`.${SELECT_CLASS}`);
    if (!selected) return;
    selected.classList.remove(SELECT_CLASS);
    getSelection().removeAllRanges();
}

/** Holding selects text again, until another part of the page is tapped. */
function startSelection(message) {
    const { t } = getContext();
    endSelection();
    message.classList.add(SELECT_CLASS);
    toastr.info(t`Hold the text to select it.`);
}

/**
 * @param {Element} message
 * @returns {boolean} Whether the menu was opened
 */
function openMessageMenu(message) {
    const { t, chat, actions } = getContext();
    const messageId = Number(message.getAttribute('mesid'));
    const edit = message.querySelector('.mes_edit');
    // Not on the start page
    if (!chat[messageId] || !isShown(edit)) return false;

    const getItem = (key, label, icon, run) => ({ key, label, icon: `fa-solid ${icon}`, run });
    const listed = actions.list('message', { messageId });
    const copy = listed.find(x => x.element.classList.contains('mes_copy'));
    const bookmark = message.querySelector('.mes_bookmark');
    const isBusy = document.body.dataset.generating === 'true' || Boolean(document.querySelector('#curEditTextarea'));
    const items = [
        getItem('edit', t`Edit`, 'fa-pencil', () => press(edit)),
        copy && getItem('copy', copy.label, 'fa-copy', () => press(copy.element)),
        getItem('select', t`Select text`, 'fa-i-cursor', () => startSelection(message)),
        isShown(bookmark) && getItem('bookmark', t`Open checkpoint chat`, 'fa-flag', () => press(bookmark)),
        ...listed.filter(x => x !== copy).map((x, i) => ({ key: x.id ?? `action-${i}`, label: x.label, icon: `fa-solid ${x.icon}`, run: () => press(x.element) })),
        !isBusy && { ...getItem('delete', t`Delete`, 'fa-trash-can', () => deleteMessage(messageId)), danger: true },
    ].filter(Boolean);
    openMenu(chat[messageId].name, items);
    return true;
}

function cancelHold() {
    clearTimeout(hold?.timer);
    hold = null;
}

function onPointerDown(event) {
    cancelHold();
    ignoreTapsUntil = 0;
    const { target } = event;
    if (!(target instanceof Element)) return;
    const message = target.closest('#chat .mes');
    if (!target.closest(`.${SELECT_CLASS}`)) endSelection();
    if (event.pointerType !== 'touch' || !event.isPrimary || !message || target.closest(IGNORED) || message.matches(`.${SELECT_CLASS}`) || message.querySelector('.edit_textarea, .reasoning_edit_textarea')) return;
    const timer = window.setTimeout(() => {
        cancelHold();
        if (!message.isConnected || !openMessageMenu(message)) return;
        ignoreTapsUntil = Infinity;
        navigator.vibrate?.(15);
    }, HOLD_TIME);
    hold = { x: event.clientX, y: event.clientY, timer, message };
}

function onPointerMove(event) {
    if (hold && Math.hypot(event.clientX - hold.x, event.clientY - hold.y) > HOLD_DISTANCE) cancelHold();
}

function onPointerEnd() {
    cancelHold();
    if (ignoreTapsUntil === Infinity) ignoreTapsUntil = Date.now() + RELEASE_TIME;
}

export function initMessageMenu() {
    if (activated || !getContext().isMobile()) return;
    activated = true;
    // Holding would select text instead
    document.body.classList.add('qol-message-menu');
    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('pointermove', onPointerMove, true);
    document.addEventListener('pointerup', onPointerEnd, true);
    document.addEventListener('pointercancel', onPointerEnd, true);
    document.addEventListener('contextmenu', event => {
        if (hold || ignoreTapsUntil === Infinity) event.preventDefault();
    }, true);
    document.addEventListener('click', event => {
        // Clicks from code are not the release of a finger
        if (event.isTrusted && Date.now() < ignoreTapsUntil) {
            event.preventDefault();
            event.stopImmediatePropagation();
            return;
        }
        const hint = event.target instanceof Element && event.target.closest('#chat .extraMesButtonsHint');
        if (hint && openMessageMenu(hint.closest('.mes'))) event.stopImmediatePropagation();
    }, true);
}

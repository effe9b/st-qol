import { createElement, createIconButton, openSheet } from './sheet.js';
import { getHidden, getSummaries, getSummarySettings, openSummaries, summarizeHidden } from './summaries.js';

const STORAGE_KEY = 'QoLTweaks_KeptMessages';
const DEFAULT_KEPT = 30;
/** Before the tokens are counted while the number changes, in milliseconds */
const COUNT_DELAY = 300;

let activated = false;

const getContext = () => SillyTavern.getContext();

/** @returns {number[]} IDs of the messages that are in the prompt */
function getVisible() {
    return getContext().chat.map((_, i) => i).filter(i => !getContext().chat[i].is_system);
}

/**
 * @param {number[]} ids In ascending order
 * @param {boolean} hide
 */
async function setHidden(ids, hide) {
    const { hideChatMessageRange } = await import('/scripts/chats.js');
    // One call for each group of successive messages, because each call saves the chat
    for (let i = 0; i < ids.length;) {
        const start = i;
        while (ids[i + 1] === ids[i] + 1) i++;
        await hideChatMessageRange(ids[start], ids[i], !hide);
        i++;
    }
}

/** @param {number[]} ids */
async function hideMessages(ids) {
    const { t, getCurrentChatId } = getContext();
    if (!ids.length) {
        toastr.info(t`No messages to hide.`);
        return;
    }
    const chatId = getCurrentChatId();
    await setHidden(ids, true);
    toastr.success(t`Tap to undo`, `${t`Hidden messages`}: ${ids.length}`, {
        onclick: () => {
            if (getContext().getCurrentChatId() === chatId) setHidden(ids, false);
        },
    });
    if (getSummarySettings().auto) await summarizeHidden();
}

function openHideMenu() {
    const { t, chat, accountStorage, getTokenCountAsync, saveSettingsDebounced } = getContext();
    const visible = getVisible();
    const hidden = getHidden();
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();

    const header = createElement('div', 'qol-sheet-header');
    header.append(createElement('h3', '', t`Hide old messages`), createIconButton('fa-xmark', t`Close`, () => dialog.close()));

    const row = createElement('label', 'hide-messages-number');
    const slider = /** @type {HTMLInputElement} */ (createElement('input'));
    const number = /** @type {HTMLInputElement} */ (createElement('input', 'text_pole'));
    slider.type = 'range';
    number.type = 'number';
    number.inputMode = 'numeric';
    slider.setAttribute('aria-label', t`Messages to keep`);
    for (const input of [slider, number]) {
        input.min = '1';
        input.max = String(Math.max(1, visible.length));
    }
    row.append(createElement('span', '', t`Messages to keep`), number);

    const info = createElement('small', 'hide-messages-info');
    const createItem = (icon, label, onClick) => {
        const button = /** @type {HTMLButtonElement} */ (createElement('button', 'qol-sheet-item'));
        button.type = 'button';
        button.append(createElement('i', `fa-solid ${icon}`), createElement('span', '', label));
        button.addEventListener('click', () => {
            dialog.close();
            onClick();
        });
        return button;
    };
    const getIds = () => visible.slice(0, -Number(slider.value));
    const hide = createItem('fa-eye-slash', t`Hide`, () => {
        accountStorage.setItem(STORAGE_KEY, slider.value);
        hideMessages(getIds());
    });
    const items = createElement('div', 'qol-sheet-items');
    items.append(hide);
    if (hidden.length) items.append(createItem('fa-eye', `${t`Unhide all`} (${hidden.length})`, () => setHidden(hidden, false)));

    const summaries = getSummaries().length;
    items.append(createItem('fa-book-open', `${t`Summaries`} (${summaries})`, () => setTimeout(openSummaries)));

    const auto = createElement('label', 'checkbox_label hide-messages-auto');
    const checkbox = /** @type {HTMLInputElement} */ (createElement('input'));
    checkbox.type = 'checkbox';
    checkbox.checked = getSummarySettings().auto;
    checkbox.addEventListener('change', () => {
        getSummarySettings().auto = checkbox.checked;
        saveSettingsDebounced();
    });
    auto.append(checkbox, createElement('span', '', t`Summarize hidden messages`));

    let timer = 0;
    const update = (value, isTyping = false) => {
        slider.value = String(value || 1);
        if (!isTyping) number.value = slider.value;
        const ids = getIds();
        const text = `${t`Messages to hide`}: ${ids.length}`;
        info.textContent = text;
        hide.disabled = !ids.length;
        clearTimeout(timer);
        if (!ids.length) return;
        timer = window.setTimeout(async () => {
            const current = timer;
            const tokens = await getTokenCountAsync(ids.map(i => chat[i].mes).join('\n'), 0);
            if (current === timer) info.textContent = `${text}, ${t`Tokens`}: ${tokens.toLocaleString()}`;
        }, COUNT_DELAY);
    };
    slider.addEventListener('input', () => update(slider.value));
    number.addEventListener('input', () => update(number.value, true));
    number.addEventListener('change', () => update(number.value));
    update(accountStorage.getItem(STORAGE_KEY) ?? DEFAULT_KEPT);

    const hint = createElement('small', '', t`Hidden messages stay in the chat. Only their summaries are sent to the AI.`);
    const dialog = openSheet([header, row, slider, info, auto, items, hint], { className: 'hide-messages', onClose: () => clearTimeout(timer) });
}

export function initHideMessages() {
    if (activated) return;
    activated = true;
    const { actions, t } = getContext();
    actions.register('qol-tweaks:hide-messages', { place: 'input', label: t`Hide old messages`, icon: 'fa-eye-slash', run: openHideMenu });
    actions.register('qol-tweaks:hide-up-to-here', {
        place: 'message',
        label: t`Hide up to here`,
        icon: 'fa-angles-up',
        run: ({ messageId }) => hideMessages(getVisible().filter(i => i <= messageId)),
    });
}

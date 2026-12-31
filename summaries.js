import { createElement, createIconButton, openSheet } from './sheet.js';
import { NEUTRAL_SAMPLERS } from './sprite-rules.js';

const MODULE_NAME = 'message_summaries';
const PROMPT_KEY = 'qol-tweaks-summaries';
const DEFAULT_WORDS = 300;
/** More messages are split into several summaries, which keeps more details */
const MAX_TOKENS = 10000;
/** For the instructions and earlier summaries */
const RESERVED_TOKENS = 1500;
/** Earlier summaries that the AI gets to understand the messages */
const CONTEXT_SUMMARIES = 2;
const TEMPERATURE = 0.3;
/** Also identifies the requests */
const PROMPT_START = 'You summarize a part of a story';

/**
 * Summaries are saved with the chat. Each summarized message has the ID of its summary, so the list is right after messages were deleted or a branch was created.
 * @typedef {object} Summary
 * @property {string} id
 * @property {string} name
 * @property {string} text
 */

/** @typedef {{ summary: Summary, ids: number[], isUsed: boolean }} Listed */

/** @type {HTMLElement|null} */
let page = null;
/** @type {string|null} ID of the summary in the editor */
let edited = null;
let isRunning = false;
let isCancelled = false;
let activated = false;

const getContext = () => SillyTavern.getContext();

/** @returns {{ auto: boolean, words: number }} */
export function getSummarySettings() {
    const { extensionSettings } = getContext();
    return extensionSettings[MODULE_NAME] ??= { auto: false, words: DEFAULT_WORDS };
}

/** @returns {number[]} IDs of the hidden messages. Comments and help texts are never in the prompt. */
export function getHidden() {
    const { chat } = getContext();
    return chat.map((_, i) => i).filter(i => chat[i].is_system && [undefined, 'narrator'].includes(chat[i].extra?.type));
}

/** @returns {Summary[]} */
const getAll = () => getContext().chatMetadata[MODULE_NAME] ??= [];

/** @returns {Listed[]} In the order of the messages */
export function getSummaries() {
    const { chat } = getContext();
    return getAll().map(summary => {
        const ids = chat.map((_, i) => i).filter(i => chat[i].extra?.[MODULE_NAME] === summary.id);
        // The messages themselves are in the prompt otherwise
        return { summary, ids, isUsed: ids.some(i => chat[i].is_system) };
    }).filter(x => x.ids.length).sort((a, b) => a.ids[0] - b.ids[0]);
}

/** @returns {number[]} IDs of the hidden messages without a summary */
export function getUnsummarized() {
    const { chat } = getContext();
    const known = new Set(getAll().map(x => x.id));
    return getHidden().filter(i => chat[i].mes.trim() && !known.has(chat[i].extra?.[MODULE_NAME]));
}

/** Settings for creative writing would make facts up. The answer still differs a bit each time. */
function onSettingsReady(settings) {
    const texts = Array.isArray(settings.messages) ? settings.messages.map(x => x.content) : [settings.prompt];
    if (!texts.some(x => typeof x === 'string' && x.includes(PROMPT_START))) return;
    if (typeof settings.temperature === 'number') settings.temperature = Math.min(settings.temperature, TEMPERATURE);
    if (typeof settings.prompt !== 'string') return;
    for (const [key, value] of Object.entries({ ...NEUTRAL_SAMPLERS, top_k: 0 })) {
        if (settings[key] !== undefined) settings[key] = value;
    }
}

/** Adds the summaries before the chat. */
function updatePrompt() {
    const texts = getSummaries().filter(x => x.isUsed && x.summary.text.trim())
        .map(({ summary }) => `${summary.name}:\n${summary.text.trim()}`);
    const value = texts.length ? `[Summary of earlier events, which are not in the chat below]\n${texts.join('\n\n')}\n[End of summary]` : '';
    // Position 0: after the character. It only changes with the summaries, so the prompt can be cached.
    getContext().setExtensionPrompt(PROMPT_KEY, value, 0, 0);
}

const getSystemPrompt = (words, user) => `${PROMPT_START}, so that its writer can continue without rereading it. Do not continue the story.

- Tell what happened in the order in which it happened, in the past tense and the third person, with names. Go through all messages up to the last one.
- Check who does what to whom, and why.
- Only use what is in the messages. Do not add, guess or judge anything.
- In the messages, "you" usually means ${user}.
- Leave out greetings, small talk and descriptions that change nothing.
- At most ${words} words.

After the summary, list the facts that matter later, one per line. Leave out a line if there is nothing for it:
- Promises and agreements
- Secrets, and who must not know them
- Who has which important object
- Injuries and other lasting changes
- Relationships
- Next plans, with place and time
- Where everybody is at the end

Answer in this form, and write nothing else:
Title: a short name for this part, at most 6 words
Summary: the summary
Facts:
- the facts`;

/**
 * @param {number[]} ids Messages to summarize
 * @returns {Promise<{ name: string, text: string }>}
 */
async function requestSummary(ids) {
    const { chat, name1, generateRaw, substituteParams } = getContext();
    const { words } = getSummarySettings();
    const earlier = getSummaries().filter(x => x.ids[0] < ids[0] && !x.ids.some(i => ids.includes(i))).slice(-CONTEXT_SUMMARIES);
    const messages = ids.map(i => `${chat[i].name}: ${substituteParams(chat[i].mes).trim()}`);
    const prompt = [
        earlier.length ? `EARLIER EVENTS (only for understanding, do not repeat them)\n${earlier.map(x => x.summary.text).join('\n\n')}` : '',
        `PART TO SUMMARIZE\n${messages.join('\n\n')}`,
        'END OF THE PART\nWrite its title and summary.',
    ].filter(Boolean).join('\n\n');
    const answer = await generateRaw({
        systemPrompt: getSystemPrompt(words, name1),
        prompt,
        // A word is up to two tokens. The rest is for the facts.
        responseLength: words * 2 + 400,
        // Lines can start with a name
        trimNames: false,
    });
    const text = answer.replace(/^[\s\S]*<\/think(?:ing)?>/i, '').trim();
    const title = text.match(/^\W*Title\W*:\W*(.+)$/im);
    const name = title?.[1].replace(/[\s*"'#.\u201C\u201D]+$/, '').slice(0, 80) ?? '';
    const summary = text.replace(title?.[0] ?? '', '').replace(/^\W*Summary\W*:[\s*]*/i, '').trim();
    if (!summary) throw new Error('The answer has no summary.');
    return { name, text: summary };
}

/**
 * Splits messages into parts that fit into one request.
 * @param {number[]} ids
 * @returns {Promise<number[][]>}
 */
async function splitMessages(ids) {
    const { chat, mainApi, maxContext, chatCompletionSettings, getTokenCountAsync } = getContext();
    const context = mainApi === 'openai' ? Number(chatCompletionSettings.openai_max_context) : maxContext;
    const limit = Math.max(500, Math.min(MAX_TOKENS, context - RESERVED_TOKENS - getSummarySettings().words * 4 - 400));
    const getLength = i => chat[i].name.length + chat[i].mes.length + 4;
    const length = ids.reduce((sum, i) => sum + getLength(i), 0);
    // One count instead of one for each message, which can be a request each
    const tokens = await getTokenCountAsync(ids.map(i => `${chat[i].name}: ${chat[i].mes}`).join('\n\n'), 0);
    const count = Math.ceil(tokens / limit);
    const parts = [[]];
    let partLength = 0;
    for (const i of ids) {
        // Parts of about the same size
        if (partLength && partLength + getLength(i) / 2 > length / count) {
            parts.push([]);
            partLength = 0;
        }
        parts.at(-1).push(i);
        partLength += getLength(i);
    }
    return parts;
}

/**
 * @param {number[][]} parts Messages of each summary
 * @param {(part: number[], result: { name: string, text: string }) => void} onResult
 */
async function run(parts, onResult) {
    const { t, eventSource, eventTypes, getCurrentChatId, deactivateSendButtons, activateSendButtons, saveChat } = getContext();
    const chatId = getCurrentChatId();
    const onStop = () => { isCancelled = true; };
    isRunning = true;
    isCancelled = false;
    // Also shows the stop button
    deactivateSendButtons();
    eventSource.on(eventTypes.GENERATION_STOPPED, onStop);
    let toast = null;
    try {
        for (const [i, part] of parts.entries()) {
            toastr.clear(toast);
            toast = toastr.info(parts.length > 1 ? `${i + 1} / ${parts.length}` : '', t`Summarizing...`, { timeOut: 0, extendedTimeOut: 0, tapToDismiss: false });
            const { chat } = getContext();
            const messages = part.map(x => chat[x]);
            const result = await requestSummary(part);
            // Messages could have been deleted, or another chat opened
            if (isCancelled || getCurrentChatId() !== chatId || part.some((x, j) => getContext().chat[x] !== messages[j])) break;
            onResult(part, result);
            updatePrompt();
            await saveChat();
            render();
        }
    } catch (error) {
        if (!isCancelled) {
            console.error('[Summaries]', error);
            toastr.error(t`Could not summarize the messages. Check the API connection.`);
        }
    } finally {
        toastr.clear(toast);
        eventSource.removeListener(eventTypes.GENERATION_STOPPED, onStop);
        activateSendButtons();
        isRunning = false;
        render();
    }
}

/** @returns {boolean} Whether a request can be sent */
function canRun() {
    const { t, onlineStatus } = getContext();
    if (isRunning || document.body.dataset.generating === 'true') {
        toastr.info(t`Wait until the current response is finished.`);
        return false;
    }
    if (onlineStatus === 'no_connection') {
        toastr.warning(t`Not connected to API!`);
        return false;
    }
    return true;
}

/** Summarizes the hidden messages that have no summary. */
export async function summarizeHidden() {
    const { t, uuidv4 } = getContext();
    const ids = getUnsummarized();
    if (!ids.length || !canRun()) return;
    await run(await splitMessages(ids), (part, { name, text }) => {
        const { chat } = getContext();
        const id = uuidv4();
        getAll().push({ id, name: name || `${t`Summary`} ${getSummaries().length + 1}`, text });
        for (const i of part) (chat[i].extra ??= {})[MODULE_NAME] = id;
    });
}

/** Replaces the text. The name can be from the user. */
async function summarizeAgain({ summary, ids }) {
    const { t, Popup } = getContext();
    if (!canRun() || !await Popup.show.confirm(t`Summarize again?`, t`The text of this summary will be replaced.`)) return;
    await run([ids], (_, { text }) => { summary.text = text; });
}

async function deleteSummary(summary) {
    const { t, Popup, saveChat } = getContext();
    if (!await Popup.show.confirm(t`Delete this summary?`, t`Its messages stay hidden.`)) return;
    const all = getAll();
    all.splice(all.indexOf(summary), 1);
    edited = null;
    updatePrompt();
    render();
    await saveChat();
}

/** @returns {string} Such as "1–40". The first message has the ID 0. */
const getRange = ids => ids.length > 1 ? `#${ids[0]}\u2013${ids.at(-1)}` : `#${ids[0]}`;

function createItem(icon, label, onClick, isDisabled = false) {
    const button = /** @type {HTMLButtonElement} */ (createElement('button', 'qol-sheet-item'));
    button.type = 'button';
    button.disabled = isDisabled;
    button.append(createElement('i', `fa-solid ${icon}`), createElement('span', '', label));
    button.addEventListener('click', onClick);
    return button;
}

/** @param {Listed} listed */
function getDetails({ ids, isUsed }) {
    const { t } = getContext();
    return `${t`Messages`} ${getRange(ids)}${isUsed ? '' : ` \u00B7 ${t`Not in the prompt, its messages are not hidden`}`}`;
}

function renderList() {
    const { t, saveSettingsDebounced, getTokenCountAsync } = getContext();
    const settings = getSummarySettings();
    const summaries = getSummaries();
    const unsummarized = getUnsummarized().length;
    const header = createElement('div', 'qol-sheet-header');
    header.append(createElement('h3', '', t`Summaries`), createIconButton('fa-xmark', t`Close`, () => page.closest('dialog').close()));
    const total = createElement('small');
    const texts = summaries.filter(x => x.isUsed).map(x => x.summary.text);
    if (texts.length) {
        getTokenCountAsync(texts.join('\n'), 0).then(tokens => {
            total.textContent = `${t`In the prompt`}: ${texts.length}, ${t`Tokens`}: ${tokens.toLocaleString()}`;
        });
    } else {
        total.textContent = summaries.length ? '' : t`Summaries of hidden messages are sent to the AI instead of the messages.`;
    }

    const list = createElement('div', 'sprite-rules-list');
    list.append(...summaries.map(listed => {
        const card = /** @type {HTMLButtonElement} */ (createElement('button', 'sprite-rule summary-card'));
        card.type = 'button';
        card.classList.toggle('unused', !listed.isUsed);
        const text = createElement('div', 'sprite-rule-text');
        text.append(createElement('strong', '', listed.summary.name), createElement('small', '', getDetails(listed)), createElement('span', 'summary-preview', listed.summary.text));
        card.append(text, createElement('i', 'fa-solid fa-chevron-right'));
        card.addEventListener('click', () => {
            edited = listed.summary.id;
            render();
        });
        return card;
    }));

    const words = createElement('label', 'hide-messages-number');
    const input = /** @type {HTMLInputElement} */ (createElement('input', 'text_pole'));
    Object.assign(input, { type: 'number', inputMode: 'numeric', min: '50', max: '2000', step: '50', value: String(settings.words) });
    input.addEventListener('change', () => {
        settings.words = Math.min(2000, Math.max(50, Number(input.value) || DEFAULT_WORDS));
        input.value = String(settings.words);
        saveSettingsDebounced();
    });
    words.append(createElement('span', '', t`Maximum words of a summary`), input);
    page.replaceChildren(header, total, list,
        createItem('fa-wand-magic-sparkles', `${t`Summarize hidden messages`} (${unsummarized})`, summarizeHidden, !unsummarized || isRunning), words);
}

/** @param {Listed} listed */
function renderEditor(listed) {
    const { t, saveMetadataDebounced } = getContext();
    const { summary } = listed;
    const header = createElement('div', 'qol-sheet-header');
    header.append(createIconButton('fa-arrow-left', t`Back`, () => {
        edited = null;
        render();
    }), createElement('h3', '', t`Summary`), createIconButton('fa-trash-can', t`Delete`, () => deleteSummary(summary)));

    const createField = (label, tag, key) => {
        const field = createElement('label', 'sprite-rule-field');
        const input = /** @type {HTMLInputElement|HTMLTextAreaElement} */ (createElement(tag, 'text_pole'));
        input.value = summary[key];
        input.dataset.key = key;
        input.addEventListener('input', () => {
            summary[key] = input.value;
            updatePrompt();
            saveMetadataDebounced();
        });
        // The list needs a name
        if (key === 'name') {
            input.addEventListener('change', () => {
                if (!summary.name.trim()) summary.name = input.value = t`Summary`;
            });
        }
        field.append(createElement('span', '', label), input);
        return field;
    };
    page.replaceChildren(header, createField(t`Name`, 'input', 'name'), createElement('small', '', getDetails(listed)),
        createField(t`Text`, 'textarea', 'text'), createItem('fa-rotate', t`Summarize again`, () => summarizeAgain(listed), isRunning));
}

function render() {
    if (!page) return;
    const listed = getSummaries().find(x => x.summary.id === edited);
    if (listed) {
        renderEditor(listed);
    } else {
        edited = null;
        renderList();
    }
}

export function openSummaries() {
    const { t, chat, getCurrentChatId } = getContext();
    if (!getCurrentChatId() || !chat.length) {
        toastr.info(t`No chat selected.`);
        return;
    }
    edited = null;
    page = createElement('div', 'sprite-rules');
    openSheet([page], { className: 'qol-sheet-page summaries', onClose: () => { page = null; } });
    render();
}

export function initSummaries() {
    if (activated) return;
    activated = true;
    const { actions, eventSource, eventTypes, t } = getContext();
    actions.register('qol-tweaks:summaries', { place: 'wand', label: t`Summaries`, icon: 'fa-book-open', run: openSummaries });
    eventSource.on(eventTypes.CHAT_COMPLETION_SETTINGS_READY, onSettingsReady);
    eventSource.on(eventTypes.TEXT_COMPLETION_SETTINGS_READY, onSettingsReady);
    // Messages can be hidden in several ways, which have no event
    eventSource.on(eventTypes.GENERATION_AFTER_COMMANDS, updatePrompt);
    eventSource.on(eventTypes.CHAT_CHANGED, () => {
        updatePrompt();
        edited = null;
        render();
    });
}

import { createElement, createIconButton, openSheet } from './sheet.js';
import { createSpeaker, fetchGroups, findSpeaker } from './sprite-set-gallery.js';

/**
 * @typedef {object} Rule
 * @property {string} when What has to happen
 * @property {string} show Expression to show
 * @property {string} after Expression that has to be shown earlier in the scene, or an empty string
 * @property {string} until Expression to show before that, or an empty string for the usual classification
 */

const MODULE_NAME = 'sprite_rules';
const MACRO = 'spriteRules';
/** Classifier API of Character Expressions that uses the LLM Prompt, and lets extensions change it */
const MAIN_API = 2;
/** A line with only this starts a new scene */
const SCENE_BREAK = /^\s*(\*{3,}|-{3,})\s*$/m;
const FILE_NAME = 'Sprite rules.json';
const PROMPT = `{{${MACRO}}}`;
/** Start of the prompt of the first version, which had the rules in it */
const OLD_PROMPT = 'You are an expression classifier, not a roleplayer. Never continue the story. Choose the sprite that best fits';
/** Messages before the last one that can belong to the same scene */
const MAX_CONTEXT = 4;

/* The first lines also identify the requests */
const CHECK_START = 'You check what happens in a scene of a story.';
const EMOTION_START = 'You select the expression of a character in a story.';
const RESULT_START = 'Answer with exactly this word and nothing else:';

/**
 * Asks which rule applies. What the character showed before is not mentioned, because the extension decides that.
 * @param {string[]} events
 */
const getCheckPrompt = (events, name, user) => `${CHECK_START} Do not continue the story.

EVENTS
0. None of the events below
${events.map((x, i) => `${i + 1}. ${x}`).join('\n')}

RULES
- Look at the actions in all messages. If ${user} does something to ${name}, use that action and not the reaction of ${name}.
- In messages of ${name}, "you" and "your" mean ${user}, and "she", "he" or "they" is usually ${name}.
- If several events happen, use the last one. If several numbers fit it, use the lowest one.
- "Anywhere else" means every part of the body that the events above it do not name.
- Ignore how ${name} feels about it.
- The number is 0 if no event fits, if the action is done by or to somebody else than in the event, or if Real is no.

Answer with six short lines:
Action: what is done
Where: the part of the body, with the word from the event if one fits, or none
By: name of who does it
To: name of who it is done to
Real: yes if it is done in this scene, no if somebody only talks about it, offers it or remembers it
Number: the number of the event that fits both the action and the part of the body, or 0`;

/** Used if no rule applies. */
const getEmotionPrompt = (labels, name) => `${EMOTION_START} Do not continue the story.

The character is ${name}. Select the label that fits ${name} at the end of the message.
- Judge the feeling of ${name}, not the feelings of others.
- Face, body language and tone count more than spoken words. A forced smile while hurt is not joy.
- If feelings are mixed, select the strongest one that would show on the face.
- Prefer a specific label over a broad one. Use neutral only if no emotion is shown.

LABELS
${labels.join(', ')}

Answer with exactly one label from the list and nothing else.`;

/** @type {Map<string, Map<string, string>>} For each sprite folder, the first image of each expression */
const folders = new Map();
/** @type {string[]} All expressions, also the ones without a sprite */
let allLabels = [];
/** @type {{ message: object, folder: string, prompt: string }|null} Request of Character Expressions that is about to be sent */
let pending = null;
/** @type {typeof import('/scripts/extensions/expressions/index.js')|null} */
let expressions = null;
/** @type {HTMLElement|null} Content of the open page */
let page = null;
/** Index of the rule in the editor, or -1 for the list */
let edited = -1;
let activated = false;

const getContext = () => SillyTavern.getContext();

/** @returns {{ rules: Rule[], previousPrompt?: string }} */
function getSettings() {
    const settings = getContext().extensionSettings[MODULE_NAME] ??= {};
    settings.rules ??= [];
    return settings;
}

const getExpressionSettings = () => getContext().extensionSettings.expressions ?? {};
const isEnabled = () => String(getExpressionSettings().llmPrompt ?? '').includes(`{{${MACRO}}}`);
const save = () => getContext().saveSettingsDebounced();

/* Scene */

const isFromCharacter = message => !message.is_user && !message.is_system;

/**
 * Collects the expressions that a character had in the scene before a message.
 * They are saved in the messages, so swiped and deleted ones do not count.
 */
function getSeen(message) {
    const { chat } = getContext();
    const seen = new Set();
    if (SCENE_BREAK.test(message.mes)) return seen;
    for (let i = chat.indexOf(message) - 1; i >= 0; i--) {
        const { extra, mes, name } = chat[i];
        if (extra?.[MODULE_NAME]?.endsScene) break;
        // Also hidden messages, which still belong to the scene
        if (name === message.name && extra?.[MODULE_NAME]?.label) seen.add(extra[MODULE_NAME].label);
        if (SCENE_BREAK.test(mes)) break;
    }
    return seen;
}

/** Saves the next expression that Character Expressions sets for a sprite folder in the message it was classified from. */
function recordLabel(message, folder) {
    const labels = expressions?.lastExpression;
    const key = folder.split('/')[0];
    if (!labels) return;
    let value = labels[key];
    // There is no event for a repeated expression
    Object.defineProperty(labels, key, {
        configurable: true,
        enumerable: true,
        get: () => value,
        set(label) {
            Object.defineProperty(labels, key, { configurable: true, enumerable: true, writable: true, value: label });
            value = label;
            const { chat, saveMetadataDebounced } = getContext();
            if (!chat.includes(message)) return;
            message.extra ??= {};
            message.extra[MODULE_NAME] = { ...message.extra[MODULE_NAME], label };
            saveMetadataDebounced();
        },
    });
}

function startScene() {
    const { chat, t, saveMetadataDebounced } = getContext();
    const message = chat.at(-1);
    if (!message) return;
    message.extra ??= {};
    message.extra[MODULE_NAME] = { ...message.extra[MODULE_NAME], endsScene: true };
    saveMetadataDebounced();
    toastr.info(t`New scene started.`);
}

/* Prompt */

/** @returns {boolean} Whether the classifier can choose the expression */
function isAvailable(label, folder) {
    const sprites = folders.get(folder);
    return !getExpressionSettings().filterAvailable || !sprites || sprites.has(label);
}

/** Replaces the names. {{char}} is empty in group chats. */
function fillNames(text, name) {
    return getContext().substituteParams(text.trim().replace(/\s+/g, ' ').replace(/[.:]$/, '').replace(/{{char}}|\bthe character\b/gi, () => name));
}

/** @returns {Rule[]} */
const getUsableRules = () => getSettings().rules.filter(x => x.when.trim() && x.show);

/** @returns {string} The prompt for the last message of a character, if no rule applies to it */
function getRulesPrompt() {
    const { chat } = getContext();
    const speaker = findSpeaker();
    const message = chat.findLast(x => isFromCharacter(x) && x.extra?.type !== 'narrator');
    if (!message || !speaker) return '';
    recordLabel(message, speaker.activePath);

    // Expressions such as "pat" are only for the rules
    const { custom } = getExpressionSettings();
    const reserved = new Set(getUsableRules().flatMap(x => [x.show, x.until]).filter(x => custom?.includes(x)));
    const labels = allLabels.filter(x => !reserved.has(x) && isAvailable(x, speaker.activePath));
    pending = { message, folder: speaker.activePath, prompt: getEmotionPrompt(labels, message.name) };
    return pending.prompt;
}

/** Models mix up who "you" is, if a character does something to the user. Speech is not changed. */
function nameUser(text, name) {
    return text.split(/("[^"\n]*"|\u201C[^\u201D\n]*\u201D)/).map((part, i) => i % 2 ? part : part
        .replace(/\byou(['\u2019])re\b/gi, () => `${name} is`)
        .replace(/\byours?\b(?!['\u2019])/gi, () => `${name}'s`)
        .replace(/\byou(?:rself)?\b(?!['\u2019])/gi, () => name)).join('');
}

/** @returns {string} The message, and the ones it answers */
function getScene(message) {
    const { chat, name1, substituteParams } = getContext();
    const messages = [message];
    for (let i = chat.indexOf(message) - 1; i >= 0 && messages.length <= MAX_CONTEXT; i--) {
        const { is_user, is_system, name, mes } = chat[i];
        if (is_system) continue;
        // Older messages were already answered
        if (SCENE_BREAK.test(messages[0].mes) || (!is_user && (name === message.name || messages[0].is_user))) break;
        messages.unshift({ name, mes, is_user });
    }
    // What is before a scene break is another scene
    return messages.map(x => {
        const text = substituteParams(x.mes).split(new RegExp(SCENE_BREAK, 'm')).at(-1).trim();
        return `MESSAGE OF ${x.name}\n${x.is_user ? text : nameUser(text, name1)}`;
    }).join('\n\n');
}

const getWords = text => text.toLowerCase().replace(/{{\w+}}/g, ' ').match(/\p{L}+/gu) ?? [];

/**
 * Models name the right part of the body, but often the wrong rule for it.
 * Corrects this for rules that only differ in the part, and end with an "anywhere else" rule.
 * @param {Rule[]} rules
 * @param {number} index Rule that the model selected
 * @param {string} where Part of the body
 */
function matchBodyPart(rules, index, where) {
    const parts = getWords(where).filter(x => x.length > 2 && !['the', 'and', 'her', 'his', 'their'].includes(x));
    if (!parts.length || /^none\b/i.test(where)) return index;
    // "{{user}} slaps or hits {{char}}'s face": the actions are before the character
    const getActions = rule => getWords(rule.when.split(/{{char}}|\bthe character\b/i)[0]).filter(x => x.length > 2 && !/ly$/.test(x));
    const actions = getActions(rules[index]);
    const group = rules.map((_, i) => i).filter(i => getActions(rules[i]).some(x => actions.includes(x)));
    const other = group.find(i => /\b(anywhere|somewhere) else\b/i.test(rules[i].when));
    if (other === undefined) return index;
    const named = group.find(i => i !== other && parts.some(x => getWords(rules[i].when).includes(x)));
    return named ?? other;
}

/**
 * Finds the rule that applies to a message.
 * @returns {Promise<{ index: number, action: string }>} Index of the rule, or -1
 */
async function findRule(message, rules) {
    const { chat, name1, generateRaw } = getContext();
    const { name } = message;
    const answer = await generateRaw({
        systemPrompt: getCheckPrompt(rules.map(x => fillNames(x.when, name)), name, name1),
        prompt: `SCENE\n${getScene(message)}\n\nEND OF SCENE\nWhich event happens? Answer with the six lines.`,
        // Lines that start with a name are part of the answer
        trimNames: false,
    });
    const getLine = key => [...answer.matchAll(new RegExp(`^\\W*${key}\\W*:\\W*(.*)$`, 'gim'))].at(-1)?.[1].trim() ?? '';
    const action = [getLine('Action'), getLine('Where')].filter(x => x && !/^none\b/i.test(x)).join(', ');
    let index = Number(getLine('Number').match(/\d+/)?.[0] ?? 0) - 1;
    if (!rules[index] || /^no\b/i.test(getLine('Real'))) index = -1;

    // Models mix up who does it
    const isSame = (a, b) => a.toLowerCase().startsWith(b.toLowerCase());
    const by = getLine('By');
    const to = getLine('To');
    const when = rules[index]?.when.trim() ?? '';
    if (name !== name1 && /^{{user}}/i.test(when) && isSame(by, name)) index = -1;
    if (name !== name1 && /^({{char}}|the character)/i.test(when) && isSame(by, name1) && isSame(to, name)) index = -1;
    // In group chats, it can happen to another character
    const others = new Set(chat.filter(x => !x.is_user && !x.is_system && x.name !== name).map(x => x.name));
    if (/^{{user}}/i.test(when) && (isSame(to, name1) || /^you\b/i.test(to) || [...others].some(x => isSame(to, x) && !isSame(to, name)))) index = -1;
    if (index >= 0) index = matchBodyPart(rules, index, getLine('Where'));
    console.debug('[Sprite Rules]', { answer, rule: rules[index] });
    return { index, action };
}

/**
 * Checks the rules before Character Expressions sends its request.
 * @returns {Promise<string>} Expression of the rule that applies, or an empty string
 */
async function checkRules({ message, folder }) {
    const rules = getUsableRules();
    // Shown while a message is swiped
    if (!rules.length || !message.mes || message.mes === '...') return '';
    const seen = getSeen(message);
    const { index, action } = await findRule(message, rules);
    const rule = rules[index];
    const wanted = !rule ? '' : !rule.after || seen.has(rule.after) ? rule.show : rule.until;
    const label = wanted && isAvailable(wanted, folder) ? wanted : '';
    message.extra ??= {};
    message.extra[MODULE_NAME] = { ...message.extra[MODULE_NAME], action, when: rule ? fillNames(rule.when, message.name) : '' };
    console.info(`[Sprite Rules] ${message.name}: ${action || 'no action'} -> ${rule ? `rule "${rule.when}" -> ${label || 'emotion'}` : 'no rule, emotion'}`);
    return label;
}

/** The prompt is a list of messages with Chat Completion, and otherwise one text. */
async function onPromptReady(data) {
    const request = pending;
    const contains = text => typeof text === 'string' && text.includes(request.prompt);
    if (!request || !(Array.isArray(data.chat) ? data.chat.some(x => contains(x.content)) : contains(data.prompt))) return;
    pending = null;
    // After Character Expressions, which adds its labels to the next request
    const { eventSource, eventTypes } = getContext();
    eventSource.makeLast(eventTypes.TEXT_COMPLETION_SETTINGS_READY, onSettingsReady);

    let label = '';
    // From an earlier swipe
    delete request.message.extra?.[MODULE_NAME]?.when;
    try {
        label = await checkRules(request);
    } catch (error) {
        console.error('[Sprite Rules]', error);
    }
    // The message is left out if the expression is known. Models could continue the story otherwise.
    const { substituteParams, mainApi } = getContext();
    const system = label ? '' : request.prompt;
    const text = label
        ? `${RESULT_START} ${label}`
        : `MESSAGE OF ${request.message.name}\n${substituteParams(request.message.mes)}\n\nEND OF MESSAGE\nWhich label fits?`;
    if (Array.isArray(data.chat)) {
        data.chat = [...(system ? [{ role: 'system', content: system }] : []), { role: 'user', content: text }];
    } else {
        // Uses the instruct template
        const { createRawPrompt } = await import('/script.js');
        data.prompt = createRawPrompt(text, mainApi, false, false, system, '');
    }
}

/** Text Completion settings that make answers predictable. Some have several names. */
export const NEUTRAL_SAMPLERS = {
    top_k: 1,
    rep_pen: 1,
    repetition_penalty: 1,
    repeat_penalty: 1,
    encoder_repetition_penalty: 1,
    presence_penalty: 0,
    frequency_penalty: 0,
    no_repeat_ngram_size: 0,
    dry_multiplier: 0,
    xtc_probability: 0,
    mirostat: 0,
    mirostat_mode: 0,
    smoothing_factor: 0,
    dynamic_temperature: false,
    dynatemp_range: 0,
    min_length: 0,
    min_tokens: 0,
    adaptive_target: -0.01,
    ban_eos_token: false,
    ignore_eos: false,
};

/** The same message always gets the same result. */
function onSettingsReady(settings) {
    const texts = Array.isArray(settings.messages) ? settings.messages.map(x => x.content) : [settings.prompt];
    const starts = [CHECK_START, EMOTION_START, RESULT_START];
    if (!texts.some(text => typeof text === 'string' && starts.some(x => text.includes(x)))) return;
    if (typeof settings.temperature === 'number') settings.temperature = 0;
    if (typeof settings.prompt === 'string') {
        // Samplers for creative writing punish words that are already in the prompt
        for (const [key, value] of Object.entries(NEUTRAL_SAMPLERS)) {
            if (settings[key] !== undefined) settings[key] = value;
        }
    }
    // Character Expressions would only allow its own labels
    if (settings.json_schema) delete settings.json_schema;
}

function setPrompt(prompt) {
    const input = /** @type {HTMLTextAreaElement} */ (document.getElementById('expression_llm_prompt'));
    input.value = prompt;
    input.dispatchEvent(new Event('input', { bubbles: true }));
}

function setEnabled(enabled) {
    const settings = getSettings();
    if (enabled) {
        settings.previousPrompt = getExpressionSettings().llmPrompt;
        setPrompt(PROMPT);
        // The other strategy collects the whole chat first
        document.getElementById('expression_prompt_raw').click();
    } else if (settings.previousPrompt !== undefined) {
        setPrompt(settings.previousPrompt);
        delete settings.previousPrompt;
    } else {
        document.getElementById('expression_llm_prompt_restore').click();
    }
    save();
    render();
}

function selectMainApi() {
    const select = /** @type {HTMLSelectElement} */ (document.getElementById('expression_api'));
    select.value = String(MAIN_API);
    select.dispatchEvent(new Event('change', { bubbles: true }));
    render();
}

/** Loads which expressions the characters of the chat have. */
async function loadFolders() {
    const { characters, characterId, groups, groupId } = getContext();
    if (!expressions) return;
    const avatars = groupId ? groups.find(x => x.id === groupId)?.members ?? [] : [characters[characterId]?.avatar];
    const labels = [...await expressions.getExpressionsList()];
    allLabels = labels;
    await Promise.all(avatars.map(async avatar => {
        const character = characters.find(x => x.avatar === avatar);
        if (!character) return;
        const path = createSpeaker(avatar, character.name).activePath;
        try {
            const sprites = await fetchGroups(path, labels);
            folders.set(path, new Map(sprites.map(x => [x.label, x.sprites[0].src])));
        } catch (error) {
            console.warn('[Sprite Rules]', error);
        }
    }));
}

/* Page */

/** @returns {string|undefined} Image of an expression, of the last speaker or of the open character */
function getImage(label) {
    const { characters, characterId } = getContext();
    const character = characters[characterId];
    const speaker = findSpeaker() ?? (character && createSpeaker(character.avatar, character.name));
    return speaker ? folders.get(speaker.activePath)?.get(label) : undefined;
}

function createSprite(label) {
    const element = createElement('span', 'sprite-rule-sprite');
    const src = getImage(label);
    if (src) {
        const image = document.createElement('img');
        image.src = src;
        image.alt = '';
        element.append(image);
    } else {
        element.append(createElement('i', 'fa-solid fa-image'));
    }
    element.append(createElement('small', '', label));
    return element;
}

/** @param {Rule} rule */
function createCard(rule, index) {
    const { t } = getContext();
    const card = /** @type {HTMLButtonElement} */ (createElement('button', 'sprite-rule'));
    card.type = 'button';
    const sprites = createElement('span', 'sprite-rule-sprites');
    if (rule.after && rule.until) sprites.append(createSprite(rule.until), createElement('i', 'fa-solid fa-arrow-right'));
    sprites.append(createSprite(rule.show));
    const text = createElement('span', 'sprite-rule-text');
    text.append(createElement('span', '', rule.when || t`No condition`));
    if (rule.after) text.append(createElement('small', '', `${t`Only after`}: ${rule.after}`));
    card.append(text, sprites);
    card.addEventListener('click', () => openEditor(index));
    return card;
}

function openEditor(index) {
    edited = index;
    render();
    page.scrollTop = 0;
}

function addRule() {
    const { rules } = getSettings();
    rules.push({ when: '', show: '', after: '', until: '' });
    openEditor(rules.length - 1);
}

function renderList() {
    const { t, chat } = getContext();
    const { rules } = getSettings();
    const header = createElement('div', 'qol-sheet-header');
    header.append(createElement('h3', '', t`Sprite Rules`),
        createIconButton('fa-file-import', t`Import`, importRules),
        createIconButton('fa-file-export', t`Export`, exportRules),
        createIconButton('fa-xmark', t`Close`, () => page.closest('dialog').close()));

    const toggle = createElement('label', 'checkbox_label sprite-rules-toggle');
    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.checked = isEnabled();
    checkbox.addEventListener('change', () => setEnabled(checkbox.checked));
    toggle.append(checkbox, createElement('span', '', t`Use sprite rules`));
    const hint = createElement('small', '', t`Replaces the LLM Prompt of Character Expressions. Each character message sends two extra requests.`);

    const content = [header, toggle, hint];
    if (isEnabled() && Number(getExpressionSettings().api) !== MAIN_API) {
        const notice = createElement('div', 'sprite-rules-notice');
        const button = createElement('button', 'menu_button', t`Select Main API`);
        button.addEventListener('click', selectMainApi);
        notice.append(createElement('span', '', t`Requires Main API as the Classifier API.`), button);
        content.push(notice);
    }

    const checked = isEnabled() && chat.findLast(isFromCharacter);
    if (checked && checked.extra?.[MODULE_NAME]?.when !== undefined) {
        const { action, when, label } = checked.extra[MODULE_NAME];
        const last = createElement('div', 'sprite-rules-last');
        last.append(createElement('small', '', `${t`Last message`}: ${checked.name}`),
            createElement('span', '', action || t`No action`),
            createElement('small', '', `${when || t`No rule`} → ${label ?? ''}`));
        content.push(last);
    }

    const list = createElement('div', 'sprite-rules-list');
    list.append(...rules.map(createCard));
    const add = createElement('button', 'qol-sheet-item');
    add.append(createElement('i', 'fa-solid fa-plus'), createElement('span', '', t`Add rule`));
    add.addEventListener('click', addRule);
    content.push(list, add);

    if (chat.length) {
        const scene = createElement('button', 'qol-sheet-item');
        scene.append(createElement('i', 'fa-solid fa-clapperboard'), createElement('span', '', t`New scene`));
        scene.addEventListener('click', startScene);
        content.push(scene, createElement('small', '', t`Resets which expressions were shown. A line with *** or --- in a message does the same.`));
    }
    page.replaceChildren(...content);
}

/** @returns {HTMLElement} Labeled list of expressions */
function createSelect(rule, key, label, labels, onChange) {
    const { t } = getContext();
    const row = createElement('label', 'sprite-rule-field');
    const select = /** @type {HTMLSelectElement} */ (createElement('select', 'text_pole'));
    select.dataset.key = key;
    select.append(new Option(key === 'show' ? t`Select an expression` : t`[ None ]`, ''));
    // The rule can be from another installation
    for (const x of new Set([...labels, rule[key]].filter(Boolean))) {
        select.append(new Option(getImage(x) ? x : `${x} (${t`no sprite`})`, x));
    }
    select.value = rule[key];
    select.addEventListener('change', () => {
        rule[key] = select.value;
        save();
        onChange();
    });
    row.append(createElement('span', '', label), select);
    return row;
}

async function renderEditor() {
    const { t } = getContext();
    const { rules } = getSettings();
    const index = edited;
    const rule = rules[index];
    const labels = [...await expressions.getExpressionsList()];
    if (!page || edited !== index) return;
    // Those with sprites first
    labels.sort((a, b) => Number(Boolean(getImage(b))) - Number(Boolean(getImage(a))) || a.localeCompare(b));

    const move = step => {
        rules.splice(index, 1);
        rules.splice(index + step, 0, rule);
        save();
        edited = index + step;
        render();
    };
    const goBack = () => {
        if (!rule.when.trim() && !rule.show) rules.splice(index, 1);
        edited = -1;
        save();
        render();
    };
    const up = createIconButton('fa-chevron-up', t`Move up`, () => move(-1));
    const down = createIconButton('fa-chevron-down', t`Move down`, () => move(1));
    up.disabled = index === 0;
    down.disabled = index === rules.length - 1;
    const remove = createIconButton('fa-trash-can', t`Delete`, async () => {
        const { Popup } = getContext();
        if (!await Popup.show.confirm(t`Delete this rule?`, null)) return;
        rules.splice(index, 1);
        edited = -1;
        save();
        render();
    });
    const header = createElement('div', 'qol-sheet-header');
    header.append(createIconButton('fa-arrow-left', t`Back`, goBack), createElement('h3', '', `${t`Rule`} ${index + 1}`), up, down, remove);

    const when = createElement('label', 'sprite-rule-field');
    const input = /** @type {HTMLTextAreaElement} */ (createElement('textarea', 'text_pole'));
    input.rows = 3;
    input.value = rule.when;
    input.placeholder = t`{{user}} pats the character's head`;
    input.addEventListener('input', () => {
        rule.when = input.value;
        save();
    });
    when.append(createElement('span', '', t`If`), input);

    // Not in the placeholder, which is hidden while writing
    const tips = createElement('ul', 'sprite-rule-tips');
    tips.append(...[
        t`Start with who does it: {{user}} or {{char}}`,
        t`Avoid "is patted by {{user}}"`,
        t`Action first, then the part of the body: {{user}} pats, strokes or rubs the character's head or hair`,
        t`One event per rule, without feelings or reactions`,
        t`For the rest of the body, add a last rule with the same actions: {{user}} pats, strokes or rubs the character anywhere else`,
    ].map(x => createElement('li', '', x)));

    const fields = [
        when,
        tips,
        createSelect(rule, 'show', t`Show`, labels, render),
        createSelect(rule, 'after', t`Only after this expression was shown in the scene`, labels, render),
    ];
    if (rule.after) fields.push(createSelect(rule, 'until', t`Until then, show`, labels, render));
    page.replaceChildren(header, ...fields);
}

function render() {
    if (!page) return;
    if (getSettings().rules[edited]) {
        renderEditor();
    } else {
        edited = -1;
        renderList();
    }
}

function exportRules() {
    const blob = new Blob([JSON.stringify(getSettings().rules, null, 4)], { type: 'application/json' });
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = FILE_NAME;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

function importRules() {
    const { t } = getContext();
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.json';
    input.addEventListener('change', async () => {
        try {
            const imported = JSON.parse(await input.files[0].text());
            if (!Array.isArray(imported) || !imported.length || !imported.every(x => typeof x?.when === 'string' && typeof x.show === 'string')) throw new Error('Not a list of rules');
            const { rules } = getSettings();
            const isSame = (a, b) => ['when', 'show', 'after', 'until'].every(key => a[key] === b[key]);
            const added = imported
                .map(({ when, show, after, until }) => ({ when, show, after: String(after ?? ''), until: String(until ?? '') }))
                .filter(x => !rules.some(y => isSame(x, y)));
            rules.push(...added);
            save();
            render();
            toastr.success(`${t`Rules imported:`} ${added.length}`);
        } catch (error) {
            console.error('[Sprite Rules]', error);
            toastr.error(t`The file does not contain sprite rules.`);
        }
    });
    input.click();
}

export async function openSpriteRules() {
    const { t } = getContext();
    if (!expressions || !document.getElementById('expression_llm_prompt')) {
        toastr.error(t`Character Expressions is disabled.`);
        return;
    }
    edited = -1;
    page = createElement('div', 'sprite-rules');
    openSheet([page], { className: 'qol-sheet-page', onClose: () => { page = null; } });
    render();
    await loadFolders();
    if (edited === -1) render();
}

function registerMacro() {
    const { macros, powerUserSettings, registerMacro: registerLegacyMacro } = getContext();
    const description = 'Returns the sprite rules for the last character message. For the LLM Prompt of Character Expressions.';
    if (powerUserSettings.experimental_macro_engine) macros.register(MACRO, { handler: getRulesPrompt, description });
    else registerLegacyMacro(MACRO, getRulesPrompt, description);
}

export function initSpriteRules() {
    if (activated) return;
    activated = true;
    const { eventSource, eventTypes, actions, t } = getContext();
    registerMacro();
    actions.register('qol-tweaks:sprite-rules', { place: 'wand', label: t`Sprite Rules`, icon: 'fa-list-check', run: openSpriteRules });

    const load = () => loadFolders().catch(error => console.error('[Sprite Rules]', error));
    import('/scripts/extensions/expressions/index.js').then(module => {
        expressions = module;
        if (isEnabled() && getExpressionSettings().llmPrompt.startsWith(OLD_PROMPT)) setPrompt(PROMPT);
        load();
    }, error => console.warn('[Sprite Rules]', error));
    eventSource.on(eventTypes.CHAT_COMPLETION_PROMPT_READY, onPromptReady);
    eventSource.on(eventTypes.GENERATE_AFTER_COMBINE_PROMPTS, onPromptReady);
    eventSource.on(eventTypes.CHAT_COMPLETION_SETTINGS_READY, onSettingsReady);
    // Sprites can be added at any time, and the sprite set can change
    for (const event of [eventTypes.CHAT_CHANGED, eventTypes.MESSAGE_SENT]) eventSource.on(event, load);
}

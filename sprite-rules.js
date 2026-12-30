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
/** Classifier APIs of Character Expressions that use the LLM Prompt: Main API and WebLLM */
const LLM_APIS = [2, 3];
/** A line with only this starts a new scene */
const SCENE_BREAK = /^\s*(\*{3,}|-{3,})\s*$/m;
const FILE_NAME = 'Sprite rules.json';
const PROMPT = `You are an expression classifier, not a roleplayer. Never continue the story. Choose the sprite that best fits the character who wrote the message to classify.

{{user}}'S PREVIOUS MESSAGE (context only, do not classify it):
<context>
{{lastUserMessage}}
</context>

{{${MACRO}}}

GENERAL RULES
Use these only if no custom rule gives a label.
1. Judge the character's own feeling, not {{user}}'s or anyone else's.
2. If the feeling changes, use the one at the end of the message.
3. Face, body language and tone count more than spoken words. A forced smile while hurt is not joy.
4. If feelings are mixed, choose the strongest one that would show on the face.
5. Prefer a specific label over a broad one, for example embarrassment over nervousness when the character blushes.
6. Use neutral only if no emotion is shown.

LABELS
{{labels}}

Answer with exactly one label from the list, spelled the same way. No explanation, no punctuation, no other words.`;

/** @type {Map<string, Map<string, string>>} For each sprite folder, the first image of each expression */
const folders = new Map();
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
        if (isFromCharacter(chat[i]) && name === message.name && extra?.[MODULE_NAME]?.label) seen.add(extra[MODULE_NAME].label);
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

/** @returns {string} The rules for the last message of a character, for the LLM Prompt */
function getRulesPrompt() {
    const { chat, substituteParams } = getContext();
    const speaker = findSpeaker();
    const message = chat.findLast(x => isFromCharacter(x) && x.extra?.type !== 'narrator');
    if (!message || !speaker) return '';
    const seen = getSeen(message);
    recordLabel(message, speaker.activePath);

    const lines = [];
    const labels = new Set();
    for (const { when, show, after, until } of getSettings().rules) {
        if (!when.trim() || !show) continue;
        const isLocked = Boolean(after) && !seen.has(after);
        const label = isLocked ? until : show;
        if (label && !isAvailable(label, speaker.activePath)) continue;
        const trigger = when.trim().replace(/\s+/g, ' ').replace(/[.:]$/, '');
        labels.add(show);
        if (label) labels.add(label);
        if (!isLocked) lines.push(`- If ${trigger} -> "${label}"`);
        else if (label) lines.push(`- If ${trigger} -> "${label}". In this case, never use "${show}".`);
        else lines.push(`- If ${trigger}, never use "${show}".`);
    }
    if (!lines.length) return '';

    const custom = [...labels].filter(x => getExpressionSettings().custom?.includes(x));
    if (custom.length) lines.push(`- If none of these happens, never use ${custom.map(x => `"${x}"`).join(', ')}.`);
    const intro = 'CUSTOM RULES\nCheck these from top to bottom. The first rule that clearly matches decides the label, whatever the character feels. '
        + 'It must really happen in {{user}}\'s previous message or in the message to classify, not just be mentioned, offered, imagined or remembered. '
        + 'Decide by what happens, not by how the character reacts. If several of these things happen, use the last one.';
    // {{char}} is empty in group chats
    return substituteParams([intro, ...lines].join('\n').replace(/{{char}}/gi, message.name));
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
        // The other strategy sends the whole chat, with the prompt at its end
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
    select.value = String(LLM_APIS[0]);
    select.dispatchEvent(new Event('change', { bubbles: true }));
    render();
}

/** Loads which expressions the characters of the chat have. */
async function loadFolders() {
    const { characters, characterId, groups, groupId } = getContext();
    if (!expressions) return;
    const avatars = groupId ? groups.find(x => x.id === groupId)?.members ?? [] : [characters[characterId]?.avatar];
    const labels = await expressions.getExpressionsList();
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
    const hint = createElement('small', '', t`Replaces the LLM Prompt of Character Expressions. Each character message sends an extra request.`);

    const content = [header, toggle, hint];
    if (isEnabled() && !LLM_APIS.includes(Number(getExpressionSettings().api))) {
        const notice = createElement('div', 'sprite-rules-notice');
        const button = createElement('button', 'menu_button', t`Select Main API`);
        button.addEventListener('click', selectMainApi);
        notice.append(createElement('span', '', t`Requires Main API or WebLLM as the Classifier API.`), button);
        content.push(notice);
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
    const labels = await expressions.getExpressionsList();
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

    const fields = [
        when,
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
        load();
    }, error => console.warn('[Sprite Rules]', error));
    // Sprites can be added at any time, and the sprite set can change
    for (const event of [eventTypes.CHAT_CHANGED, eventTypes.MESSAGE_SENT]) eventSource.on(event, load);
}

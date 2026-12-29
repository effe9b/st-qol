/** Generations that are not messages of a member */
const HIDDEN_TYPES = ['quiet', 'impersonate'];

/** @type {HTMLElement|null} */
let row = null;
/** What the row was made from, to only redraw it after changes */
let rowState = '';
/** @type {string|null} Avatar file of the member who writes */
let writer = null;
let isRequested = false;
let isHiddenGeneration = false;
let activated = false;

const getContext = () => SillyTavern.getContext();

/**
 * Lets a member write the next message, like the speech bubble in the list of group members.
 * @param {string} avatar
 */
async function speak(avatar) {
    const { t, characters, generate, onlineStatus } = getContext();
    if (isRequested) return;
    isRequested = true;
    try {
        const { is_send_press } = await import('/script.js');
        const { is_group_generating } = await import('/scripts/group-chats.js');
        const characterId = characters.findIndex(x => x.avatar === avatar);
        if (is_send_press || is_group_generating || characterId === -1) return;
        if (onlineStatus === 'no_connection') {
            toastr.error(t`Not connected to API!`);
            return;
        }
        setWriter(avatar);
        await withoutDraft(() => generate('normal', { force_chid: characterId }));
    } catch (error) {
        // The core shows its own message
        console.error('[Group Speakers]', error);
    } finally {
        isRequested = false;
        setWriter(null);
    }
}

/**
 * Text in the message input would be sent before the reply. This keeps it there.
 * @param {() => Promise<any>} run
 */
async function withoutDraft(run) {
    const input = /** @type {HTMLTextAreaElement} */ (document.getElementById('send_textarea'));
    const draft = input.value;
    const { getCurrentChatId } = getContext();
    const chatId = getCurrentChatId();
    const setInput = text => {
        input.value = text;
        input.dispatchEvent(new Event('input', { bubbles: true }));
    };
    if (draft) setInput('');
    try {
        await run();
    } finally {
        if (draft && !input.value && getCurrentChatId() === chatId) setInput(draft);
    }
}

/** @param {string|null} avatar */
function setWriter(avatar) {
    writer = avatar;
    showWriter();
}

function showWriter() {
    if (!row) return;
    row.classList.toggle('busy', Boolean(writer));
    for (const button of row.children) {
        const isWriting = button instanceof HTMLElement && button.dataset.avatar === writer;
        if (isWriting && !button.classList.contains('writing')) button.scrollIntoView({ block: 'nearest', inline: 'nearest' });
        button.classList.toggle('writing', isWriting);
    }
}

/** @param {{ avatar: string, name: string, muted: boolean }} member */
function createMember({ avatar, name, muted }) {
    const { t } = getContext();
    const button = document.createElement('button');
    button.type = 'button';
    button.dataset.avatar = avatar;
    button.title = name;
    button.setAttribute('aria-label', t`Trigger a message from ${name}`);
    button.classList.toggle('muted', muted);
    const image = document.createElement('img');
    image.alt = '';
    // Thumbnails are too small to be sharp here
    image.src = `/characters/${encodeURIComponent(avatar)}`;
    button.append(image);
    button.addEventListener('click', () => speak(avatar));
    return button;
}

/**
 * Moves the row down to the chat, or to the message input while the chat is hidden. Themes and custom CSS can leave a
 * space between them.
 */
function place() {
    if (!row) return;
    row.style.translate = '';
    const isBelowChat = getComputedStyle(row).order !== '0';
    const target = document.getElementById(isBelowChat ? 'form_sheld' : 'chat');
    const gap = target.getBoundingClientRect().top - row.getBoundingClientRect().bottom;
    if (gap > 0) row.style.translate = `0 ${gap}px`;
}

/** Shows the members of the open group above the chat. */
function update() {
    const { characters, groups, groupId } = getContext();
    const group = groupId ? groups.find(x => x.id === groupId) : null;
    const members = (group?.members ?? [])
        .map(avatar => characters.find(x => x.avatar === avatar))
        .filter(Boolean)
        .map(({ avatar, name }) => ({ avatar, name, muted: Boolean(group.disabled_members?.includes(avatar)) }));
    if (!members.length) {
        row?.remove();
        row = null;
        return;
    }

    const state = JSON.stringify([groupId, members]);
    if (row && state === rowState) return place();
    rowState = state;
    row?.remove();
    row = document.createElement('div');
    row.id = 'group_speakers';
    row.append(...members.map(createMember));
    document.getElementById('chat').before(row);
    showWriter();
    place();
}

export function initGroupSpeakers() {
    if (activated) return;
    activated = true;

    const { eventSource, eventTypes } = getContext();
    for (const name of ['CHAT_CHANGED', 'GROUP_UPDATED', 'CHARACTER_PAGE_LOADED', 'CHARACTER_EDITED']) {
        eventSource.on(eventTypes[name], update);
    }
    const resizeObserver = new ResizeObserver(place);
    for (const id of ['sheld', 'chat', 'form_sheld']) resizeObserver.observe(document.getElementById(id));
    // Visual Novel mode, the image of a greeting and other changes of the layout
    new MutationObserver(place).observe(document.body, { attributes: true, attributeFilter: ['class'] });
    eventSource.on(eventTypes.GROUP_WRAPPER_STARTED, ({ type }) => {
        isHiddenGeneration = HIDDEN_TYPES.includes(type);
        update();
    });
    eventSource.on(eventTypes.GROUP_MEMBER_DRAFTED, characterId => {
        if (!isHiddenGeneration) setWriter(getContext().characters[characterId]?.avatar ?? null);
    });
    eventSource.on(eventTypes.GROUP_WRAPPER_FINISHED, () => setWriter(null));
}

const ACTION_ID = 'qol-tweaks:sprite-view';
const ACTIVE_CLASS = 'sprite-view-active';

/** @type {HTMLImageElement|null} */
let view = null;
/** Sprite of the last update */
let lastSprite = '';
let activated = false;

const getContext = () => SillyTavern.getContext();

/** @returns {string} Source of the sprite that is shown now, or an empty string */
function getCurrentSprite() {
    // While a sprite fades in, the new image is the last one
    const getSource = (/** @type {Element|undefined} */ holder) => [...holder?.querySelectorAll('img') ?? []].at(-1)?.getAttribute('src') ?? '';

    // In Visual Novel mode on desktop, each group member has an image. Use the one of the last speaker.
    const members = [...document.querySelectorAll('#visual-novel-wrapper .expression-holder:not(.hidden)')];
    if (getContext().groupId && document.body.classList.contains('waifuMode') && members.length) {
        const avatar = getContext().chat.findLast(x => !x.is_user && !x.is_system)?.original_avatar;
        const speaker = members.find(x => x.getAttribute('data-avatar') === avatar);
        return getSource(speaker) || members.map(getSource).find(Boolean) || '';
    }

    return lastSprite || getSource(document.getElementById('expression-holder'));
}

function update() {
    const active = Boolean(view);
    document.body.classList.toggle(ACTIVE_CLASS, active);
    document.querySelector(`[data-action-id="${ACTION_ID}"]`)?.setAttribute('aria-pressed', String(active));
}

function close() {
    view?.remove();
    view = null;
    update();
}

function toggle() {
    if (view) return close();

    const { t } = getContext();
    const sprite = getCurrentSprite();
    if (!sprite) {
        toastr.info(t`No sprite to show.`);
        return;
    }

    view = document.createElement('img');
    view.id = 'sprite_view';
    view.alt = '';
    view.src = sprite;
    document.body.append(view);
    // Closes the keyboard on phones
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    update();
}

function onExpressionUpdated({ imageSrc }) {
    lastSprite = imageSrc ?? '';
    if (!view) return;
    const sprite = getCurrentSprite();
    if (sprite) view.src = sprite;
    else close();
}

export function initSpriteView() {
    if (activated) return;
    activated = true;

    const { eventSource, eventTypes, actions, t } = getContext();
    eventSource.on(eventTypes.EXPRESSION_UPDATED, onExpressionUpdated);
    eventSource.on(eventTypes.CHAT_CHANGED, () => {
        lastSprite = '';
        close();
    });
    actions.register(ACTION_ID, {
        place: 'input',
        label: t`Show or hide the full-screen sprite`,
        icon: 'fa-image-portrait',
        run: toggle,
    });
    update();
}

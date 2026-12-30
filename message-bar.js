import { createPins, getIconClasses, openMenu } from './sheet.js';

const STORAGE_KEY = 'QoLTweaks_MessageBarButtons';
const HIDDEN_CLASS = 'qol-bar-hidden';
/** These are always visible, or only while they are needed */
const FIXED = '#qol_bar_menu, #send_but, .mes_stop, .stscript_btn';

/** @type {ReturnType<typeof createPins>} */
let pins;
let activated = false;

const getContext = () => SillyTavern.getContext();
const getKey = element => element.dataset.actionId || element.id;

/** @returns {HTMLElement[]} Buttons that can be hidden, also the ones that are turned off in the settings */
function getButtons() {
    return [...document.querySelectorAll('#leftSendForm > *, #rightSendForm > *')]
        .filter(x => x instanceof HTMLElement && getKey(x) && !x.matches(FIXED));
}

/** @returns {string} */
function getLabel(element) {
    const { t } = getContext();
    switch (element.id) {
        case 'options_button': return t`Chat options`;
        case 'extensionsMenuButton': return t`Extensions`;
        default: return element.title || element.getAttribute('aria-label') || element.textContent.trim() || getKey(element);
    }
}

function press(element) {
    // The menu of the options button closes unless the button has the focus
    element.focus({ preventScroll: true });
    element.click();
}

function update() {
    for (const button of getButtons()) button.classList.toggle(HIDDEN_CLASS, !pins.has(getKey(button)));
}

function openBarMenu() {
    const { t } = getContext();
    const items = getButtons()
        .filter(x => getComputedStyle(x).display !== 'none')
        .map(x => ({ key: getKey(x), label: getLabel(x), icon: getIconClasses(x), run: () => press(x) }));
    // Closes the keyboard, for more space
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    openMenu(t`Chat bar`, items, { pins });
}

export function initMessageBar() {
    const { isMobile, t } = getContext();
    if (activated || !isMobile()) return;
    activated = true;
    pins = createPins(STORAGE_KEY, [], update);

    const button = document.createElement('div');
    button.id = 'qol_bar_menu';
    button.className = 'fa-solid fa-plus interactable';
    button.title = t`More buttons`;
    button.tabIndex = 0;
    button.setAttribute('role', 'button');
    button.addEventListener('click', openBarMenu);
    document.getElementById('leftSendForm').prepend(button);
    document.body.classList.add('qol-message-bar');

    // Extensions add their buttons at any time
    const observer = new MutationObserver(update);
    for (const id of ['leftSendForm', 'rightSendForm']) observer.observe(document.getElementById(id), { childList: true });
    update();
}

import { createPins, getIconClasses, openMenu } from './sheet.js';

const STORAGE_KEY = 'QoLTweaks_TopBarButtons';
const DEFAULT_PINS = ['sys-settings-button', 'backgrounds-button', 'extensions-settings-button', 'rightNavHolder'];
const HIDDEN_CLASS = 'qol-drawer-hidden';

/** @type {ReturnType<typeof createPins>} */
let pins;
let activated = false;

const getContext = () => SillyTavern.getContext();

/** @returns {HTMLElement[]} */
function getDrawers() {
    return [...document.querySelectorAll('#top-settings-holder > .drawer')]
        .filter(x => x instanceof HTMLElement && x.id && x.querySelector('.drawer-toggle'));
}

/** @returns {string} */
function getLabel(drawer) {
    const { t } = getContext();
    // Its tooltip is the state of the connection
    if (drawer.id === 'sys-settings-button') return t`API Connections`;
    const toggle = drawer.querySelector('.drawer-toggle');
    return toggle.querySelector('.drawer-icon')?.getAttribute('title') || toggle.getAttribute('title') || drawer.id;
}

function update() {
    for (const drawer of getDrawers()) drawer.classList.toggle(HIDDEN_CLASS, !pins.has(drawer.id));
}

function openTopMenu() {
    const { t } = getContext();
    const items = getDrawers()
        .filter(x => getComputedStyle(x).display !== 'none')
        .map(x => ({
            key: x.id,
            label: getLabel(x),
            icon: getIconClasses(x.querySelector('.drawer-icon') ?? x.querySelector('.drawer-toggle')),
            run: () => x.querySelector('.drawer-toggle').click(),
        }));
    openMenu(t`Menu`, items, { pins });
}

export function initTopBar() {
    const { isMobile, t } = getContext();
    if (activated || !isMobile()) return;
    activated = true;
    pins = createPins(STORAGE_KEY, DEFAULT_PINS, update);

    const button = document.createElement('div');
    button.id = 'qol_top_menu';
    button.className = 'fa-solid fa-bars interactable';
    button.title = t`Menu`;
    button.tabIndex = 0;
    button.setAttribute('role', 'button');
    button.addEventListener('click', openTopMenu);
    const holder = document.getElementById('top-settings-holder');
    holder.prepend(button);
    document.body.classList.add('qol-top-bar');
    new MutationObserver(update).observe(holder, { childList: true });
    update();
}

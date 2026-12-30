/**
 * @typedef {object} SheetItem
 * @property {string} key Unique within its menu
 * @property {string} label
 * @property {string} icon Font Awesome classes
 * @property {() => any} run
 * @property {boolean} [danger] Whether the item deletes something
 */

/** @type {HTMLDialogElement|null} */
let sheet = null;

const getContext = () => SillyTavern.getContext();

/**
 * @param {string} tag
 * @param {string} [className]
 * @param {string} [text]
 * @returns {HTMLElement}
 */
export function createElement(tag, className = '', text = '') {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (text) element.textContent = text;
    return element;
}

/** @returns {HTMLButtonElement} */
export function createIconButton(icon, title, onClick) {
    const button = /** @type {HTMLButtonElement} */ (createElement('button', `qol-icon fa-solid ${icon}`));
    button.type = 'button';
    button.title = title;
    button.setAttribute('aria-label', title);
    button.addEventListener('click', onClick);
    return button;
}

/** Shows toasts above the open dialog, or in the page after it was closed. */
async function moveToasts() {
    const { fixToastrForDialogs } = await import('/scripts/popup.js');
    fixToastrForDialogs();
}

/**
 * Opens a menu at the bottom of the screen, or a page. The back gesture, Escape and a tap beside it close it.
 * @param {HTMLElement[]} content
 * @param {object} [options]
 * @param {string} [options.className]
 * @param {() => void} [options.onClose]
 * @returns {HTMLDialogElement}
 */
export function openSheet(content, { className = '', onClose } = {}) {
    sheet?.close();
    const dialog = /** @type {HTMLDialogElement} */ (createElement('dialog', `qol-sheet ${className}`));
    dialog.tabIndex = -1;
    dialog.autofocus = true;
    dialog.append(...content);
    dialog.addEventListener('click', event => {
        if (event.target === dialog) dialog.close();
    });
    dialog.addEventListener('close', () => {
        if (sheet === dialog) sheet = null;
        // Toasts may be inside
        moveToasts().finally(() => dialog.remove());
        onClose?.();
    });
    sheet = dialog;
    document.body.append(dialog);
    dialog.showModal();
    moveToasts();
    return dialog;
}

/**
 * Opens a menu of large buttons.
 * @param {string} title
 * @param {SheetItem[]} items
 * @param {object} [options]
 * @param {ReturnType<typeof createPins>} [options.pins] Lets the user select which of the items are always visible
 */
export function openMenu(title, items, { pins } = {}) {
    const { t } = getContext();
    const header = createElement('div', 'qol-sheet-header');
    const grid = createElement('div', 'qol-sheet-items');
    let isEditing = false;

    const render = () => {
        grid.replaceChildren(...items.map(item => {
            const button = /** @type {HTMLButtonElement} */ (createElement('button', 'qol-sheet-item'));
            button.type = 'button';
            button.classList.toggle('danger', Boolean(item.danger));
            button.append(createElement('i', item.icon), createElement('span', '', item.label));
            if (isEditing) {
                button.setAttribute('aria-pressed', String(pins.has(item.key)));
                button.append(createElement('i', 'qol-sheet-pin fa-solid fa-thumbtack'));
            }
            button.addEventListener('click', () => {
                if (isEditing) {
                    pins.toggle(item.key);
                    button.setAttribute('aria-pressed', String(pins.has(item.key)));
                    return;
                }
                dialog.close();
                // After this click, which would close the menu that the item opens
                setTimeout(item.run);
            });
            return button;
        }));
    };

    header.append(createElement('h3', '', title));
    if (pins) {
        const edit = createIconButton('fa-thumbtack', t`Select visible buttons`, () => {
            isEditing = !isEditing;
            edit.classList.toggle('active', isEditing);
            edit.setAttribute('aria-pressed', String(isEditing));
            header.firstElementChild.textContent = isEditing ? t`Visible buttons` : title;
            render();
        });
        header.append(edit);
    }
    header.append(createIconButton('fa-xmark', t`Close`, () => dialog.close()));
    render();
    const dialog = openSheet([header, grid]);
}

/**
 * Remembers which buttons of a bar are visible.
 * @param {string} storageKey
 * @param {string[]} defaults
 * @param {() => void} onChange
 */
export function createPins(storageKey, defaults, onChange) {
    const { accountStorage } = getContext();
    let keys = defaults;
    try {
        const saved = JSON.parse(accountStorage.getItem(storageKey));
        if (Array.isArray(saved)) keys = saved;
    } catch {
        // Damaged entry: use the defaults
    }
    return {
        has: (/** @type {string} */ key) => keys.includes(key),
        toggle(/** @type {string} */ key) {
            keys = keys.includes(key) ? keys.filter(x => x !== key) : [...keys, key];
            accountStorage.setItem(storageKey, JSON.stringify(keys));
            onChange();
        },
    };
}

/** @returns {string} Font Awesome classes of the icon of a button */
export function getIconClasses(element) {
    const icon = element.matches('[class*="fa-"]') ? element : element.querySelector('[class*="fa-"]');
    return [...icon?.classList ?? []].filter(x => x.startsWith('fa-')).join(' ') || 'fa-solid fa-puzzle-piece';
}

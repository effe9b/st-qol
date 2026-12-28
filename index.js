import { initGreetingGallery } from './greeting-gallery.js';
import { cleanSpriteSetGallery, initSpriteSetGallery } from './sprite-set-gallery.js';
import { initSpriteView } from './sprite-view.js';

/** One entry for each tweak. An error in one does not stop the others. */
const TWEAKS = [initGreetingGallery, initSpriteSetGallery, initSpriteView];

export function onActivate() {
    for (const init of TWEAKS) {
        try {
            init();
        } catch (error) {
            console.error('[QoL Tweaks]', init.name, error);
        }
    }
}

export function onClean() {
    cleanSpriteSetGallery();
}

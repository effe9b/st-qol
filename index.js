import { initGreetingGallery } from './greeting-gallery.js';
import { initGroupSpeakers } from './group-speakers.js';
import { initGroupSprites } from './group-sprites.js';
import { initLandingPage } from './landing-page.js';
import { cleanSpriteSetGallery, initSpriteSetGallery } from './sprite-set-gallery.js';
import { initSpriteSwipe } from './sprite-swipe.js';
import { initSpriteView } from './sprite-view.js';

/** One entry for each tweak. An error in one does not stop the others. */
const TWEAKS = [initGreetingGallery, initSpriteSetGallery, initSpriteView, initGroupSprites, initLandingPage, initGroupSpeakers, initSpriteSwipe];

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

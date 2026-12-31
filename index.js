import { initGreetingGallery } from './greeting-gallery.js';
import { initGroupSpeakers } from './group-speakers.js';
import { initGroupSprites } from './group-sprites.js';
import { initHideMessages } from './hide-messages.js';
import { initLandingPage } from './landing-page.js';
import { initMessageBar } from './message-bar.js';
import { initMessageMenu } from './message-menu.js';
import { initSpriteRules } from './sprite-rules.js';
import { cleanSpriteSetGallery, initSpriteSetGallery } from './sprite-set-gallery.js';
import { initSpriteSwipe } from './sprite-swipe.js';
import { initSpriteView } from './sprite-view.js';
import { initSummaries } from './summaries.js';
import { initTopBar } from './top-bar.js';

/** One entry for each tweak. An error in one does not stop the others. */
const TWEAKS = [
    initGreetingGallery, initSpriteSetGallery, initSpriteView, initGroupSprites, initLandingPage, initGroupSpeakers, initSpriteSwipe,
    initSpriteRules, initHideMessages, initSummaries, initMessageMenu, initMessageBar, initTopBar,
];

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

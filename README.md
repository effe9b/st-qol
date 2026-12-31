# QoL Tweaks

SillyTavern extension with interface tweaks for phones and desktop. Requires SillyTavern 1.20.1 or newer.

## Install

In SillyTavern, open **Extensions**, select **Install extension** and paste the link of this repository.

Without a repository: put this folder into `data/<user>/extensions/` and reload the page.

Remove the separate extensions **Greeting Gallery** and **Sprite Set Gallery** first. Their saved images and folders are used by this one.

## Landing Page

![Landing page with recent chats, all characters, and the chats of one character](previews/landing-page.webp)

On phones, replaces the start page with previews. **Recent** shows characters and groups, the last used ones first. **Characters** shows only characters, by name, and your folders. The page opens with the last selected one.

- Select one to start a new chat or to open one of its chats. Pinned chats are at the top, then the most recent ones. Pins here and on the start page of SillyTavern do not change each other.
- **New group chat** starts one with this character. Select the other members and the reply strategy, such as **Manual** or **Natural order**. The members get the order in which they are selected. A group with the same members and reply strategy is used again.
- A new chat opens the **Greeting Gallery**.
- Folders are the ones of the character list: tags with **Tags as Folders**. Characters in a closed folder are only shown inside of it. Characters in an open folder are shown outside too. Folders can contain other folders. The search finds characters in all folders.
- **Characters** has the sorting and the filters of the character list: favorites, groups, folders and tags. Tap once to only show them, again to hide them, and a third time to turn the filter off. Groups are only shown while their filter is on. Filters here and in the character list do not change each other.
- The house button shows the start page of SillyTavern, with recent chats, links and **Temporary Chat**. **Characters** goes back.

![Menu for a new group chat, with an open folder, and the new group chat](previews/new-group-chat.webp)

## Greeting Gallery

![Greeting panels, the image of a selected greeting, and the chat over it](previews/greeting-gallery.webp)

Shows a character's starting messages as full-screen image panels when a new chat opens.

- Tap a panel to select that message. Its image fills the screen below the top bar until the first message is sent. Character sprites appear after that.
- At first, only the image is shown. Scroll a bit to show the chat, which looks as set in your theme.
- Each panel uses the first image in its message. To use another one, tap the pencil, then the panel, and paste an image URL.
- In the same place, select the character cards that a message requires. They are shown on its panel. Cards that are not in your library are marked in red.
- A panel with required cards opens a group chat of the character and these cards, with the message as the first one. A group with exactly these members is used again, with a new chat. Otherwise, a new group is created. **Solo** opens the message without the other cards.
- To let a character write the first message, tap their avatar (see **Group Speakers**).
- Open the gallery again from the wand menu: **Starting messages**. This works until the first message is sent.

SillyTavern blocks external images by default. Allow them for a character with **Ext. Media**.

Image URLs and the names of required cards are saved in the character card (`data.extensions.greeting_gallery`) and are included when the card is exported.

## Sprite Set Gallery

![Sprite sets, expressions, and the images of one expression](previews/sprite-set-gallery.webp)

Replaces the long sprite list of **Character Expressions** with three levels of previews:

1. **Sprite sets**: the main folder of the character and its subfolders. Tap one to use it and see its expressions.
2. **Expressions**: **emotions** contains all default expressions. Custom expressions are next to it, with one preview for each. The number shows how many images it has.
3. **Images**: all images of one expression, such as `sadness-1` and `sadness-2`. Tap one to show it.

An expression with a single image is shown right away. Images are shown when their name starts with a known expression: a default one, or one from **Custom Expressions**.

**From the chat:** the masks button beside the message input opens the same previews above the chat bar. The panel closes when you select an image, and opens at the same place the next time.

**Subfolders:** SillyTavern cannot list subfolders. Add their names with the folder button, separated by commas. Each name has to be added only once and is checked for every character. Folders used as a **Sprite Folder Override** are added automatically.

**Group chats:** tap an avatar to manage the sprites of that member. Pick the last speaker to follow the chat again.

**Upload and delete:** the list button switches to the built-in list. In group chats, it is available for the last speaker.

## Sprite View

![A chat, and its sprite on the whole screen](previews/sprite-view.webp)

The portrait button beside the message input hides the chat and shows the current sprite on the whole screen below the top bar. On upright screens, the sprite is enlarged to fill it, and cropped where it does not fit. Select it again to return to the chat. The sprite follows expression changes.

## Sprite Swipe

Swipe right over the sprite to show the next image of the same expression, such as `sadness-1` after `sadness`. Swipe left for the previous one. This also works in the **Sprite View**. In group chats, swipe over the active sprite.

## Group Sprites

![Sprites of three members, rotated by a tap, and a member who is writing](previews/group-chats.webp)

On phones in Visual Novel mode, group chats also show the sprites of two other members behind the active one, each in one half of the screen. They are as large as the active sprite, and cropped to their half. In larger groups, these are the members who spoke last. Members who did not speak yet fill the free places.

Tap the middle of the screen to rotate the sprites. Tap near the left or right edge to bring that sprite to the front. The active one takes its place. The next message shows its speaker again.

## Group Speakers

Group chats show the avatars of their members above the chat, as large as the rectangle avatars of SillyTavern. Tap one to let that member write the next message, with any reply order. Text in the message input stays there and is not sent.

The avatar of the member who is writing lights up. Muted members are faded, but can be tapped as well.

## Message Menu

![Menus of a message, the chat bar and the top bar](previews/menus.webp)

On phones, hold a message to open its actions as large buttons: edit, copy, delete, branch and all others. The **…** button of a message opens the same menu. To select text, use **Select text** first, then hold the text.

## Chat Bar and Top Bar

On phones, both bars only show a few buttons. The others are in the menus **+** beside the message input and **☰** at the top.

Tap the pin in a menu to select which buttons are always visible. At first, these are only the ones for API connections, backgrounds, extensions and characters.

## Hide Messages

![Menu for hiding old messages](previews/hide-messages.webp)

Hides many messages at once, like `/hide`. Hidden messages stay in the chat and are not sent to the AI. This makes room in the context.

- **Hide old messages** beside the message input, or in its **+** menu on phones, keeps the selected number of messages and hides all before them. **Unhide all** includes them again.
- **Hide up to here** in the menu of a message hides it and all before it.
- Tap the notification to undo.

### Summaries

![Hiding with a summary, the list of summaries, and one summary](previews/summaries.webp)

The AI can read summaries instead of the hidden messages. The prompt then has the character, the summaries and the messages that are not hidden.

- Turn on **Summarize hidden messages** in the menu to do it each time messages are hidden. Without it, use the button in **Summaries**, which is in this menu and in the wand menu.
- Each hidden part gets its own summary with a name. Long parts are split into several. Select one to change its name or text, to summarize it again, or to delete it. Deleting keeps the messages hidden.
- Messages are only summarized once. If all messages of a summary are unhidden, it is not in the prompt.
- Summaries are saved with the chat, and branches keep the ones for their messages.
- The current API writes them. The stop button cancels. Check the text: models can leave out or confuse something.

## Sprite Rules

![List of rules, and one rule](previews/sprite-rules.webp)

Selects the expression by what happens in the chat, instead of only by emotion. Open **Sprite Rules** in the wand menu and turn on **Use sprite rules**. This replaces the **LLM Prompt** of Character Expressions. Your own prompt is restored when you turn it off.

- **If** describes what has to happen, such as `{{user}} pats the character's head`. **Show** is the expression for it. Rules higher in the list take priority.
- **Only after** needs another expression first. **Until then, show** is used before that. Example: show `head` only after `pat`, and until then `pat`.
- Each character message sends two extra requests: which rule applies, and then the expression. The extension remembers which expressions were shown and decides the order, not the AI.
- **Last message** shows what the AI saw in the last message, and the rule that was used. The browser console shows it for each message as `[Sprite Rules]`.
- Each character has its own memory. Swiped and deleted messages do not count, hidden ones do.
- A new scene resets the memory: a line with only `***` or `---` in a message, or the **New scene** button.
- New expressions such as `pat` have to be added under **Custom Expressions** first, with a sprite. With **Filter expressions for available sprites**, rules without a sprite are left out.
- Requires **Main API** as the Classifier API. Small models make more mistakes.
- With KoboldCpp, start it with `--smartcache 5`. The chat and the rules then stay in memory between the requests, so replies start sooner. This uses more RAM.
- The file buttons import and export the rules.

### Writing Rules

- Start with who does it: `{{user}} pats the character on the head`, or `{{char}} is crying`. Avoid `the character is patted by {{user}}`: such a rule can be ignored.
- Write `{{user}}`, and `{{char}}` or `the character`. Only these are replaced with the names.
- Write the action first, then the character and the part of the body. Similar words help: `{{user}} pats, strokes or rubs the character's head, hair or ears`.
- One event per rule, without feelings or reactions.
- For parts of the body, end with a rule for `anywhere else`. The same actions, such as `pats, strokes or rubs`, should be in all of these rules.

## Edge Space

On phones, the icons in the top bar and beside the message input keep a distance from rounded or curved screen edges. To change it, add this to **User Settings > Custom CSS**, with `0px` for none:

```css
:root { --qol-edge-space: 20px; }
```

## Files

`index.js` starts the tweaks. Each tweak has its own file: `greeting-gallery.js`, `sprite-set-gallery.js`, `group-sprites.js`, `sprite-view.js`, `sprite-swipe.js`, `landing-page.js`, `group-speakers.js`, `sprite-rules.js`, `hide-messages.js`, `summaries.js`, `message-menu.js`, `message-bar.js` and `top-bar.js`. `sheet.js` has the menus that they share.

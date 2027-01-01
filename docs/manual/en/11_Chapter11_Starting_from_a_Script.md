# Chapter 11 Starting from a Script: Script Tab and Auto

In this chapter you create the script for the sample work "Morning at the Cat Café" and pour the dialogue and balloons into the pages.

## 11-1 Two Methods

| | Script tab | Auto tab |
| --- | --- | --- |
| Who writes the script | You | AI (you then revise it) |
| AI | Not required | A local LLM (Ollama, etc.) or Gemini is required. "Sample" can be tried without AI |
| Panel layout | Poured into a page where you already inserted a template in the Layout tab | Generated automatically from the script |
| Result | Balloons and dialogue are added to pages of an existing work | A new work with panel layouts and balloons is created |

To add dialogue to the work from Chapter 10, use the Script tab (11-2, 11-3). To build everything from a script, use Auto (11-4 to 11-6).

## 11-2 Writing a Script in the Script Tab

### Creating a work

1. Open the "Script" tab.
2. Press "New Work".
3. Enter `Morning at the Cat Café` as the title and choose "Manga" as the "Media type:".

> **Caution**
> The media type cannot be changed after creation. "Manga" and "Semi-Auto Manga" use the same screen; only their saved data is kept separately. "Novel" and "Screenplay" are still in development in v1.59.0, and their plot screens cannot be used.

> **Tip**
> If you click a work name under "Page Works" in the asset panel's "S" tab and then press "New Work", that name is used as the title.

### Registering characters (Elements)

Register characters and proper nouns in the "Elements" sub-tab so you can pick them in the plot.

1. Open the "Elements" sub-tab and press "+ Add Element".
2. Enter `Mike` as the element and something like `Calico cat waitress. Reliable, but bad at mornings` in "Details".
3. Register `Customer` in the same way.

You can write a synopsis of the whole work in the field on the right.

### Writing the plot

In the "Plot" sub-tab, write the script page by page and panel by panel.

| Column | What to write |
| --- | --- |
| Scene | What happens on that page (spans all rows of the page) |
| Panel # | The panel number |
| Image Prompt | A description of the panel's picture (used for image generation) |
| Line # | The number of the line within the panel |
| Elements | The speaker. Choose from registered elements (free input is also allowed) |
| Dialogue / Description | Dialogue or a description of the situation |
| Balloon Shape | Default, Normal (Ellipse), Rounded Rect, Thought (Bubbles), Burst, Cloud (puffy), Cloud (wavy) |

For example, page 1 of the sample could look like this:

| Panel | Elements | Dialogue | Balloon Shape |
| --- | --- | --- | --- |
| 1 | (narration) | 30 minutes before opening | Rounded Rect |
| 2 | Mike | Yawn... let's do our best today, meow | Normal (Ellipse) |
| 3 | Mike | What!? A customer already!? | Burst |

| Operation | How |
| --- | --- |
| Move between pages | < > |
| Add / delete pages | "+ Add Page" / "Delete Page" |
| Change the number of panels | The up and down buttons next to "Panels:" (4 panels at first) |
| Match the panel count to the layout | "Get from Layout". Matches the panel count of the page shown in the Layout tab |
| Add / remove dialogue lines | Click a row to select it, then "+" / "−" for dialogue |

> **Tip**
> Press the "L" button next to "Image Prompt" to have the AI set up in Workflow Studio (Ollama, etc.) suggest an image prompt from the scene and dialogue.

### Saving

Enter the title and press "Save". To open a saved work, choose it under "Saved Works" in the asset panel's "S" tab and press "Load".

The "Preview (H)" and "Preview (V)" sub-tabs show the script of all pages as easy-to-read text.

> **Caution**
> Script works are saved inside the browser. They are included in backups (Chapter 13).

## 11-3 Pouring the Script into Pages

Automatically add balloons and dialogue from the Script tab to a page in the Layout tab.

1. In the "Layout" tab, show page 1 of "Morning at the Cat Café" (with a template already inserted).
2. Go back to the "Script" tab and show page 1 of the plot.
3. Press "Get from Layout" to match the panel count to the layout page.
4. Press "Map this page to the layout". The panel-by-panel mapping is listed.
5. Press "Auto-generate balloons". Balloons are created for each line in the panels that have dialogue, and the screen switches to the Layout tab.

Balloon shapes follow the "Balloon Shape" column; rows left at "Default" become Rounded Rect. Balloon and text sizes are decided automatically according to the amount of dialogue. Then adjust positions and shapes as in Chapter 7.

> **Caution**
> Panels are matched only by panel-number order. If the script and the page have different panel counts, a warning appears and only the smaller number of panels are matched. Use "Get from Layout" first to match them.

### Generating images in bulk

The Script tab also has buttons to generate images in bulk from each panel's "Image Prompt".

| Button | Uses |
| --- | --- |
| Batch-generate images (T2I) | Workflow Studio (from text) |
| Batch-generate images (I2I) | Workflow Studio (regenerating from the current image) |
| Batch-generate images (Nanobanana) | Nanobanana (Chapter 10) |

> **Tip**
> "Batch-generate images (T2I)" and "Batch-generate images (I2I)" support prompt translation (Chapter 10, 10-5). A 🌐 appears under the Positive / Negative, and when generating, each panel's "Image Prompt" in your own language is also translated into English (all panels are translated in one go before generation starts). Nanobanana understands other languages as they are, so it is not translated.

> **Caution**
> Features that use Workflow Studio use the Workflow Studio embedded in Comic Creator's "workflow studio" tab. Switching workflows in Workflow Studio opened in a separate browser tab is not reflected.

## 11-4 Preparing Auto

In the "Auto" tab, AI creates a story and script from a theme, and even the panel layout automatically.

### Setting the AI engine

1. Open the "Auto" tab and press "⚙" above the "Chat" in the right pane.
2. Under "AI ENGINE", choose "Local LLM" or "Gemini".
3. Set the required items and press "Save Settings". Press "⚙" again to return to the Chat.

| AI engine | What to set |
| --- | --- |
| Local LLM | BACKEND (Ollama / LM Studio / Lemonade / Unsloth), URL, MODEL. Check with "Test Connection" |
| Gemini | Gemini model. The API key is shared with Nanobanana (`NANOBANANA_API_KEY` in `.env`) |

> **Caution**
> Match the local LLM URL to the address you use to open Comic Creator. If you open it at `127.0.0.1`, use something like `http://127.0.0.1:11434` (for Ollama). Mixing it with `localhost` can make the browser block the connection, resulting in "Failed to fetch".

> **Caution**
> Gemini charges according to usage.

> **Tip**
> When you choose a Gemini 4 model (gemini-4-hydrogen / neon / carbon / argon) in "Gemini model", "Thinking level" appears. Choose from "Model default" (HIGH for Hydrogen and Neon, MEDIUM for Carbon and Argon), LOW, MEDIUM, HIGH, and XHIGH (Hydrogen and Neon only). Lower levels answer faster and cost less (for example, Neon takes about 50-60 seconds at HIGH and about 20 seconds at LOW). Gemini 4 can take minutes to answer, so the app waits up to 600 seconds. It is not shown for Gemini 3.x and earlier models. The same choice is available in "Create layout with AI" in the MOSS-Image tab (saved separately).

> **Tip**
> Even without AI, you can try the whole Auto flow with "Sample" in 11-5.

### Reading the step bar

At the top of the Auto tab is a step bar: "Story", "Script", "Panels", "Image" and "Finish & export" (from v1.98.0). It shows which steps are done and how many panels have a picture. Press a step to open its screen. "Finish & export" sends all pages to the Layout tab (after a confirmation; 11-6).

## 11-5 Creating a Story and Script with Auto

### Creating the story

1. In the "Story & Script" sub-tab, press "Enter a theme / prompt".
2. Enter a theme and the number of pages, then press "Create".

   ```
   Theme: a heartwarming comedy where Mike, a calico cat waitress, is preparing a cat café before opening when a customer arrives too early
   Pages: 2
   ```

3. The title, characters, synopsis, and page breakdown appear in the "Story" tab in the center. You can edit it directly.

> **Tip**
> Without AI, press "Sample" in the theme window. A prepared theme (a Shiba Inu astronaut story) loads a story and a two-page script immediately.

Check "Avoid endings like those of my … past work(s)" in the theme window to make an ending that resembles your earlier works less likely (from v1.102.0). The AI is given the titles and endings of your saved works, up to the 12 newest. It is off at first, and your choice is remembered. It cannot be checked when you have no other saved works. It is only a request to the AI, so a similar ending can still appear. With Gemini, the titles and endings are sent to Google.

> **Tip**
> The AI is instructed to write the story and script in the display language chosen in the "Settings" tab.

### Creating the script

1. In the "Script" tab in the center, press "Create script from story".
2. A script is created in the form page → panel → dialogue.

| Panel item | Description |
| --- | --- |
| Importance | High, medium, low. Used by Auto Layout to decide panel size |
| Scene description / acting directions | A description of the panel's picture (a guide for sketching; also usable as an image prompt) |
| Dialogue | Speaker, text, and balloon type |

Pages, panels, and dialogue can also be added or deleted.

> **Tip**
> Even if the AI output is broken, the script is recovered as far as it can be read. If it does not work, open "Raw LLM output" to check the content and create it again.
> Lines that are not JSON can be read too: panel headings such as "Panel 1: The girl turns around" or "Panel 2 (importance: High)", and dialogue lines with the line in 「」 brackets, such as Girl「Huh?」 or Boy: 「Morning!」(shout). The same applies to "Apply to script" in the Chat.

### Importing and exporting the script as JSON

A script made with another AI service or your own tool can be loaded as is, in a format called JSON (from v1.98.0). No AI is used for importing.

| Button in the "Script" tab | What it does |
| --- | --- |
| Import JSON | Choose a JSON file (up to 5 MB) and import it |
| Paste JSON | Paste JSON into the box and press "Import into script" |
| Export JSON | Save the current script to a file |
| Copy JSON | Copy the current script to the clipboard |

The simplest form looks like this.

```
{
  "pages": [
    { "panels": [
      { "importance": "High",
        "action": "A black cat runs across the rooftops at night",
        "dialogues": [ { "character": "Kuro", "text": "Wait!", "bubbleType": "shout" } ] }
    ] }
  ]
}
```

| Name | Description |
| --- | --- |
| importance | High, Medium, or Low |
| action | Scene description / acting directions |
| character / text | The speaker and the line |
| bubbleType | Balloon type: speech, thought, shout, or narrator |

> **Caution**
> Importing replaces the current script. If you make a mistake, "Undo apply" in the Chat brings it back.
> Broken JSON is not imported; the reason is shown instead.

> **Tip**
> You can also take the current script out with "Copy JSON", ask another AI to "translate the dialogue into English and keep this format", and paste the result back.

### Consulting the Chat

In the "Chat" tab of the right pane, you can ask the AI about the story and script. When "Use CC tools" is on, just ask, for example "Rewrite the ending so that the dog returns to Earth", and the AI changes the story or script directly (11-7).

| Feature | Description |
| --- | --- |
| Include the current story and script as context | When on, the AI answers based on what you are editing |
| Buttons at the top | Script from story / polish dialogue / tidy up the story / create character profiles / draw finished pages (11-7) |
| Buttons below a reply | "Apply to story", "Apply to script", "To image prompt", "Copy" |
| Undo apply | Return to the state before applying (up to 10 times) |

Example: send "Make Mike's lines sound more cat-like" and press "Apply to script" on the reply.

### Saving

Give the work a name in the work bar at the top and press "Save". Your work is also saved automatically as you go.

## 11-6 Turning It into Pages with Auto Layout

In the "Auto Layout" sub-tab, create panel layouts from the script and send them to the Layout tab.

### Creating the panel layout

1. Open the "Auto Layout" sub-tab.
2. In the "Page" tab on the left, set size, style, reading order, and margins.
3. Press "Generate (all pages)". Panel layouts are created for all pages of the script.

| Item | Description |
| --- | --- |
| Style | Balanced / Asymmetric / Diagonal seams / Single column / Single row |
| Reading order | Right to left (Japanese manga) / Left to right |
| Panel gap, Outer margin | Gaps between panels and the margin around the page (press the Outer margin heading to open it) |

Panel sizes are decided by the script's "Importance". Asymmetric and Diagonal seams change each time you press the button, so press again until you like the result.

> **Tip**
> To use your own template, press "Send to Auto Layout" in the Page tab's Templates, then click it in the "Template" tab on the left to assign it to the page.

### Adjusting by hand

| Operation | How |
| --- | --- |
| Split a panel | Click a panel with the "Split (V)" / "Split (H)" tools in the center |
| Edit dialogue | Select a panel, choose a line in the properties on the right, and press "Edit"; "Add" adds a line |
| Add an image | Enter a description in the properties on the right and press "Generate & assign". When the image engine is Local (Workflow Studio), a 🌐 appears under the description, so you can write in your own language and have it translated into English (Chapter 10, 10-5) |

> **Point**
> Choose the image engine used by "Generate & assign" and similar buttons under "Image generation" in "⚙" of the right pane: "Local (Workflow Studio)", "Gemini (Nanobanana)" or "MOSS-Image" (MOSS-Image from v1.76.0).
> With MOSS-Image, the model, LoRA, steps, CFG, seed and negative prompt come from the settings chosen on the MOSS-Image tab (choose the fast preset there to make Auto faster too). Only the size is set in "⚙".
> With character reference installed (Chapter 10, 10-6), the speaker names in the panel are matched against the character reference names: matches that have pictures are used as references (up to four at once with v4 weights, only the first one with PRE1 weights), and other matches add only their appearance description. Change the referenced character with "Character reference" in the panel properties (Auto, None or a registered character). Black and white and "Also add this character's appearance description to the prompt" follow the Character reference section of the MOSS-Image tab.
> Press "Samples" in the character reference manager to add "Pochi" and "Mike", and you can try this right away with the "Sample" script in 11-5.

In "Details" on the left, set the default font, default size, and panel border width for balloon text (the Font tab's "Set as default font" also changes it).

### Making the pictures for all panels

You can generate the pictures for many panels in one go from the "Scene description / acting directions" of the script, and have them assigned to the panels (from v1.98.0). Use the "Generate images" buttons above the preview.

| Button | Target |
| --- | --- |
| Current page | Panels of the page shown |
| All pages | Panels of every page |
| Missing panels only | Panels that have no picture yet |
| Cancel generation | Shown while generating. Stops after the panel being drawn is finished |

1. Choose the engine under "Image generation" in "⚙" of the right pane.
2. Press a button, check the number of pictures and the engine, and press "OK".
3. The finished pictures appear one by one in the panels of the preview.

- Pictures that are already finished stay when you cancel. Press "Missing panels only" to continue
- Panels with an empty "Scene description / acting directions" are skipped
- Generation stops after three failures in a row
- Pictures are drawn close to the shape of the panel (from v1.98.0; the same goes for "Generate & assign")

> **Caution**
> "Current page" and "All pages" also redraw and replace the pictures of panels that already have one.
> With Gemini, you may be charged for every panel.

> **Tip**
> MOSS-Image and Gemini are automatically told to draw only the artwork, so that it does not clash with the balloons added later (Gemini from v1.98.3). Text can still appear now and then; in that case select the panel and draw it again with "Generate & assign".

### Sending to the Layout tab

Press "Detailed edit (transfer to Layout tab)".

- A new work named "Auto work name + date and time" is created containing all pages
- Panel layouts, balloons, dialogue, and assigned images become pages
- Balloons are placed in front of images
- Images keep their proportions, fill the whole panel, and are cropped to the shape of the panel (from v1.98.0)
- The screen switches to the Layout tab automatically

Then finish by adding pictures and adjusting balloons as in Chapters 6 and 7. With "Fetch from Auto" in Chapter 10's "Generate", you can use each panel's scene description and acting directions from the script as image prompts.

> **Tip**
> If you enable the "decision model" in "⚙", AI estimates balloon shapes (normal, thought, shout, narration) from dialogue and the importance of panels. The decision model's connection uses Workflow Studio's settings.

## 11-7 Asking the AI Chat to Do Work

Press "💬 AI Chat" at the top right of the screen to open a conversation panel on the right side. You can use it in every tab. In "Story & Script" of the Auto tab, the "Chat" in the right pane is the same panel.

The AI does not only answer questions. It carries out what you ask with Comic Creator's features (tools).

### How to use it

1. Set the AI engine and model with "⚙" (the same settings as in 11-4).
2. Check that "Use CC tools" is on.
3. Type your request and press Enter (Shift + Enter for a new line).

In the Layout tab, open a page first.

| Where | What you can ask for | Example |
| --- | --- | --- |
| Any tab | Find assets, check the queue and status, open a tab, make one image | "Do I have any dog assets?" |
| Layout | Read the panels and dialogue, put an image or asset into a panel, add a balloon, change the text of a balloon | "Draw a dog standing on the moon and put it in panel 3" |
| Auto | Rewrite the story, create the script, change one line of dialogue, create pages from the script, draw finished manga pages | "Change the story so that Mike comes to the moon too" |
| MOSS-Image | Change the dialogue of a finished page, redraw a panel, save as PSD | "Redraw panel 3 of m1" |

You can also send common requests with the buttons at the top of the panel.

### Drawing finished pages

From an Auto script, you can draw page pictures complete with panels, artwork, balloons, and dialogue in one go (from v1.96.0). MOSS-Image draws the artwork, so set it up first (Chapter 10, 10-6).

1. Prepare a script in the Auto tab.
2. Press "Draw finished pages" at the top of "Chat". Asking "Draw this script as finished manga pages" does the same.
3. When the confirmation shows the number of pages and the style, press "Run".

| Example request | Result |
| --- | --- |
| "Draw only page 2 as a finished page" | Draws only that page |
| "Draw the finished pages in color" | Draws in color. Without a style, pages are black and white |
| "Draw the finished pages, with a PSD" | Also saves a PSD with artwork, balloons, and text on separate layers |

You can draw up to 8 pages per request. The panels follow your Auto Layout settings (11-6). The artwork is drawn one panel at a time. If Character Reference (Chapter 10, 10-6) has a character with the name of a speaker, or a name in the scene description, of that panel, that look is used.

Each page gets a number such as `m1` or `m2`. You can then ask for corrections in the Auto tab or the MOSS-Image tab.

| Example request | Result |
| --- | --- |
| "Change the second line of m1 to ..." | Changes only the dialogue and keeps the artwork |
| "Redraw panel 3 of m1" | Redraws only that panel |
| "Save m1 as PSD" | Saves a PSD |

Pictures are saved in the `output/cc_moss` folder of ComfyUI.

> **Caution**
> Drawing one panel at a time takes a while: expect roughly 30 seconds to a minute per page, depending on your computer and the number of panels. Press "Stop" to stop partway.
> Scene descriptions can be in your own language. They are translated into English before drawing. When Prompt Translation (Chapter 13) is not available, the AI selected for the chat translates them. If the translation fails, nothing is drawn and an error is shown.

> **Tip**
> Dialogue is drawn over the artwork with a font on your computer, so the letters do not break. Now and then the artwork itself contains letters or sound effects you did not ask for, or one panel is split in two. Redraw that panel.
> If a character changes its look from panel to panel, register it in Character Reference, or write the look in the description of every panel, such as "Pochi, a Shiba Inu astronaut".
> A finished page is a single picture. To adjust pictures and balloons yourself in the Layout tab, ask "Create pages from the script" instead, or make the pages as described in 11-6.

### Showing pictures

You can show the AI your current picture and ask what it thinks or what to fix. You need a model that can read pictures (such as `gemma4:e4b`).

- Choose one in "👁 Show a picture..." to attach it to your next message: the whole page or a panel in the Layout tab, the whole canvas or the selected layer in the Image tab.
- Attach image files with "📎", by pasting into the input box, or by dropping them onto the panel (up to 4 at a time).
- With "Use CC tools" on, just ask "How does panel 3 look?" and the AI looks by itself.

After you reload the page, the AI can no longer see earlier pictures. Attach them again if needed.

### Asking for an SVG drawing

Ask, for example, "Draw a simple cat face in SVG", and the picture appears in the reply. This suits simple drawings such as icons and symbols.

- **Save SVG**: saves it to a file.
- **Put in panel**: in the Layout tab, adds it to the selected panel. Select a panel first. Pictures that use gradients or similar effects are added as images.

An animated SVG becomes a still picture when you save it or put it in a panel.

### Using skills

A skill is a set of instructions that gives the AI a fixed job. Choose one under "Skill" above the input box. The choice is remembered for each tab, and only the skills that work in that tab are listed.

1. Choose the skill you want under "Skill".
2. If a "▶" button appears at the top of the panel, press it. For a skill without the button, type your request and send it.

| Skill | Tabs | What it does | How to ask |
| --- | --- | --- | --- |
| Storyboard to Art | Layout | Draws the empty panels in order and puts the pictures in (up to 4 panels per message) | "Continue" for the remaining panels |
| Dialogue Proofreader | Layout, Auto | Finds lines that are too long or out of character and suggests numbered fixes | "Fix 1 and 3" after reading the suggestions |
| Story Editor | Auto | Points out weak spots and improves the story with you, one question at a time | "Rewrite it" when you have settled the changes |
| Four-Panel Writer | Auto | Suggests three ideas and turns the one you pick into a script of four panels | "Write it" after reading the plan |
| Dialogue Translator | Layout, Auto | Translates and replaces the dialogue of the open page (in Auto, the whole script) | "Translate into Spanish" |
| Image Prompt Writer | All | Turns a short idea into an English prompt that suits your image engine | "A samurai cat eating ramen on a rooftop" |
| Art Critique | Layout, Image | Looks at the current picture and gives advice on composition and readability (needs a model that can read pictures) | "Critique panel 2" |
| Read-Through Reviewer | Page, Layout | Reads the whole work and points out unclear parts and mismatches in clothes, held items, time of day, and so on (needs a model that can read pictures to look at the artwork) | "Continue from page 9" for the rest |
| SVG Illustrator | All | Draws simple pictures of animals, objects and so on in SVG | "Draw an elephant" |
| Comic Creator Guide | All | Answers how to use the app, based on the built-in help | "How do I resize a balloon?" |
| Skill Creator | All | Writes a new skill by asking you questions (see "Making your own skills" below) | "A skill that puts dialogue into a pirate accent" |

"Dialogue Proofreader", "Story Editor" and "Four-Panel Writer" change nothing until the AI has made a proposal. The confirmation for paid image generation appears with every skill.

For pages made from the work that is open in Auto, "Storyboard to Art" also uses the background and acting directions in the script. For other pages, it goes by the text in the balloons. Add a few words about the scene to get closer to the picture you want.

When you make a page from a "Four-Panel Writer" script, four panels of the same size are stacked from top to bottom. Writing the script replaces the current story and script. Press "Undo apply" to get them back.

"Dialogue Translator" replaces the dialogue as soon as you ask. You can limit the range, for example "Translate only page 2 into English". Vertical balloons become horizontal when they are translated into a language such as English. To go back, press "Undo" in the Layout tab or "Undo apply" in the Auto tab. Always read the translation yourself before you publish it.

For "Read-Through Reviewer" (from v1.102.0), open a work and press "▶ Read the whole work and review it". It changes nothing and reports in three parts:

- **Seen**: the people, clothes, held items, and place on each page it looked at
- **Findings**: what was expected, what was observed, the effect on the reader, and what to fix
- **Not checked**: pages and points it could not check

It looks at the pictures of up to 8 pages at a time. The line "🔎 Pages whose pictures were looked at" is a record kept by the app, not the AI's own words, so you can see which pages it really looked at. With a model that cannot read pictures, or with "Use CC tools" off, it checks only the text.

> **Caution**
> The review can miss things or mention things that are not drawn. Always compare it with the pictures. Of the models tried with Ollama, `ornith-1.5:9b` was steady, while `gemma4:e4b` and `mimo-v2.6` made more mistakes. For panels without a picture and text that sticks out, "Check before export" (Chapter 5, 5-3) is more reliable.

"Comic Creator Guide" also opens a tab when you ask, for example "Open the settings tab". Its answers can be wrong, so check the Help tab when the screen looks different.

> **Tip**
> The result of SVG Illustrator depends heavily on the model. Of the models tried with Ollama, `muse-glimmer-1.5` gave the cleanest shapes (1 to 2 minutes per picture). `ornith-1.5:9b` did better without the skill. For detailed pictures, generate an image and then convert it to SVG in the Image tab.

To stop using a skill, choose "No skill".

### Making your own skills

Press "Manage" next to "Skill" to open the list of skills. You can make your own here.

The easiest way is to have the AI write one.

1. Press "Make with AI".
2. Answer the AI's questions. It goes faster when you name the job and the tab, for example "A skill that puts dialogue into a pirate accent. I use it in the Auto tab."
3. When the skill appears in a reply, press "Save as a skill" under it. If the questions go on, send "Write it now".
4. Check the contents in the editor and press "Save".
5. Open the tab where you use it, choose it under "Skill" and try it.

| Button | What it does |
| --- | --- |
| New | Make a skill by writing the name and instructions yourself |
| Make with AI | Make a skill by answering the AI's questions |
| Import | Read a skill in an `.md` file, or a `.zip` that contains one `SKILL.md` |
| Edit, Delete | Change or remove your own skill |
| Copy and edit | Make a copy and change it. Use this to adjust the built-in skills too |
| Export | Save the skill as an `.md` file, for example to move it to another PC or browser |

These are the main fields in the editor. Only "Name" and "Instructions for the AI" are required.

| Field | What to enter |
| --- | --- |
| Instructions for the AI | The AI's role, the steps, how to answer, and what not to do |
| Text of the "▶" button | The message sent by "▶" at the top of the panel. If it is empty, there is no button |
| Tabs where it can be used | The skill is listed only in these tabs |
| CC tools the AI may use | "None (conversation only)" for advice and writing. Use "Choose" for work such as reading the page or changing dialogue |
| Change nothing until it has made a proposal | Turn this on to be safe when the skill changes the story or dialogue |

The editor also opens when you import a skill, so check the contents before you save. Skills from Workflow Studio can be imported. Tools that Comic Creator does not have are removed. Scripts and other files in the zip are not used; only `SKILL.md` is.

> **Tip**
> If a skill does not work as you want, correct the instructions with "Edit". A skill that uses the text of balloons in the Layout tab needs the "Read the page" tool. Small models follow short, specific instructions better.

> **Note**
> Your skills are saved in the browser, like your works. Clearing the site data deletes them too. They are included in the zip of "Backup & Restore" (13-2), so make a backup from time to time.
> Read the "Instructions for the AI" before you save a skill made by someone you do not know.

### Confirmation and undo

A confirmation appears in the conversation for the following work. Nothing happens until you press "Run".

- Image generation that costs money (such as Nanobanana), and image generation that may cost money
- Creating pages from the Auto script
- Drawing finished pages

Undo changes in the Layout tab with "Undo" on the panel, and changes to the Auto story and script with "Undo apply". Press "Stop" to stop the AI (an image generation that has already started runs to the end).

> **Tip**
> Images are made with the engine chosen under "Image generation" in "⚙". It changes only when you write a name, such as "Draw it with Nanobanana", and only for that request.

> **Tip**
> Tools need a model that supports tool calling. With Ollama, `gemma4:e4b` (fast) and `ornith-1.5:9b` (slower but more accurate) have been checked. If the AI only replies and does no work, be specific, such as "in panel 2", or choose a larger model.

> **Note**
> The AI's reply can differ from what was really done. The 🔧 lines above the reply show the operations that were carried out. The AI can also misread pictures, and it does not check the pictures it made by itself, so check the result yourself.
> With Gemini, each tool step calls the API, so one message can cost more. The pictures you show and the pictures the AI looks at are sent to Google.

> **Chapter summary**
> - Write it yourself in the Script tab, or let AI create it with Auto
> - In the Script tab: "Get from Layout" → "Map this page to the layout" → "Auto-generate balloons"
> - Choose the AI with "⚙" in Auto's Chat. Even without AI, try the flow with "Sample"
> - Auto goes story → script → Auto Layout → "Detailed edit (transfer to Layout tab)". Transferring creates a new work
> - The script can be imported and exported as JSON, and the pictures of the panels can be generated in one go
> - In any tab, ask the AI to do work with "💬 AI Chat". Check the 🔧 lines to see what was really done
> - To look over a work before exporting, use the "Read-Through Reviewer" skill and "Check before export" (Chapter 5)
> - "Draw finished pages" turns a script into page pictures with dialogue. Scene descriptions are translated into English automatically

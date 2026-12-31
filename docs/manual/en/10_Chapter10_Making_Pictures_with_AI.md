# Chapter 10 Making Pictures with AI: Nanobanana+, Workflow Studio, MOSS-Image, and OCR

In Chapters 10 to 12, you will use the AI-related features in order while building one sample work.

## 10-1 The Sample Work

The sample is a short two-page manga.

| Item | Details |
| --- | --- |
| Title | Morning at the Cat Café |
| Size | A4 portrait |
| Pages | 2 |
| Characters | Mike, a cat waitress, and a first-time customer |
| Synopsis | Mike is preparing the café before it opens. Then a customer arrives too early... |

What each chapter covers:

| Chapter | What you do |
| --- | --- |
| Chapter 10 (this chapter) | Create background and character pictures with AI and put them in panels |
| Chapter 11 | Write the script and have AI create the panel layout and dialogue |
| Chapter 12 | Finish with 3D poses and effects |

First, follow Chapter 4 to create the work "Morning at the Cat Café" (A4 portrait) and insert two pages using a three-panel template.

## 10-2 Two Methods Compared

Comic Creator offers two ways to make AI pictures.

| | Nanobanana | Workflow Studio integration |
| --- | --- | --- |
| Where images are generated | Google's servers (Gemini API) | ComfyUI on your own PC |
| What you need | A Gemini API key | ComfyUI-Workflow-Studio, plus image models and workflows |
| GPU | Not needed | Needed |
| Cost | Google may charge depending on usage | Free (just electricity) |
| Good for | Quick tries, keeping characters consistent with reference images | Using your favorite models, redrawing while viewing panels, partial fixes |

You can use just one of them. This chapter explains both.

> **Tip**
> The "Nanobanana+" tab also has a "Local" mode. It lets you use workflows saved in Workflow Studio (Flux.3 Image Klein, Qwen Image 2.1, and so on) on the same screen as Nanobanana (10-7).

> **Tip**
> There is also the "MOSS-Image" tab, which uses an image model that ComfyUI itself supports (10-6). It also runs on your own PC, and lets you specify where objects, characters, and dialogue go so you can generate a whole page at once.

## 10-3 Preparing Nanobanana

Nanobanana creates images with Google's Gemini API. It requires an API key. The tab is named "Nanobanana+" (it can also use local workflows; see 10-7). In this book, generating with the Gemini API is called "Nanobanana" mode.

1. Get a Gemini API key, for example from Google AI Studio (how to get it is not covered in this book).
2. Create a file named `.env` in the Comic Creator folder.

   ```
   ComfyUI/custom_nodes/comfyui-comic-creator/.env
   ```

3. Write the following line in `.env` and save it (replace `your-API-key` with your key).

   ```
   NANOBANANA_API_KEY=your-API-key
   ```

4. Restart ComfyUI.

Open the "Nanobanana+" tab and choose "Nanobanana" at the top. If there is no message saying the API key is not set, you are ready.

> **Caution**
> An API key is private information. Do not share the `.env` file with others or publish it on the internet.

> **Caution**
> `.env` is read when ComfyUI starts. Always restart ComfyUI after adding or changing the key.

### Switching the engine: ComfyUI native node

Besides generating with your own Gemini API key, Nanobanana can use ComfyUI's own Nano Banana node. Switch with "Engine" under "Nanobanana" in the "Settings" tab.

- **Gemini API (your own API key)** (default): generates directly with Google's Gemini API. History is recorded in `history.jsonl`. Needs `NANOBANANA_API_KEY` in `.env`.
- **ComfyUI native node (Comfy credits)**: generates with ComfyUI's own Nano Banana node and uses Comfy credits. Needs `COMFY_API_KEY` in `.env` (issued at platform.comfy.org).

This setting applies to the Nanobanana+ tab, to Semi-Auto Manga in the Script tab, and to the Auto tab (when its image engine is Gemini). The same selector also appears in the Nanobanana+ tab's basic settings and stays in sync with the Settings tab.

- **History**: with the native node, the generation settings are embedded in the output PNG, so automatic history recording and the "Record in History" button do not appear.
- **Save location**: images from the Nanobanana+ tab are saved to `ComfyUI/output/cc_nanobanana_native/`.
- **Unsupported**: Nano Banana Pro (gemini-3-pro-image) and Nano Banana 3 (gemini-nano-banana-3) are not supported, and Nano Banana 2 Lite is 1K only.

> **Caution**
> `COMFY_API_KEY` also takes effect only after you write it in `.env` and restart ComfyUI. Without it, the connection status reads "COMFY_API_KEY not set".

## 10-4 Making Backgrounds and Characters with Nanobanana

### Making a background

The screen is split in two: prompts and basic settings on the left, reference images (Image-to-Image) on the right. Below the tab name there is a "Nanobanana / Local" switch, and the sub-tabs are "Generation" and "Nanobanana History".

1. Open the "Nanobanana+" tab and choose "Nanobanana" at the top.
2. Enter a Positive Prompt (a description of the picture you want).
   ```
   calm cafe interior, morning light, wooden counter, manga background, monochrome
   ```
3. Choose "Model:" and "Resolution:" (aspect ratio). For a wide panel, choose the closest of 4:3, 3:2, and 16:9.
4. Press "Generate Images". After a while the result appears.

| Item | Description |
| --- | --- |
| Model: | gemini-3.1-flash-lite-image / gemini-3.1-flash-image / gemini-3-pro-image / gemini-nano-banana-2.1 / gemini-nano-banana-3 |
| Resolution: | Aspect ratio (1:1, 2:3, 3:4, 3:2, 4:3, 9:16, 16:9). When editing a reference picture, choose the ratio closest to it (with a different ratio, positions and shapes tend to shift) |
| Output Size: | 1K (default) / 2K / 4K / 8K. "8K (nano-banana-3 only)" works only with gemini-nano-banana-3 (an estimated cost is shown before generating: about $0.34 per image). Models that do not support it may stay at 1K |
| Thinking level: | Shown only for gemini-nano-banana-3. Model default (MEDIUM) / MINIMAL / HIGH. MINIMAL is fast; HIGH handles complex compositions and text instructions better but takes longer |
| Batch size: | Number of images per run |
| Negative Prompt | A description of what you do not want |

### Putting it in a panel

1. In the "Layout" tab, click the panel for the background (for example, panel 1 on page 1).
2. Return to the "Nanobanana+" tab and press "Insert into Panel" below the result.

> **Caution**
> If "Batch size:" is 2 or more, thumbnails appear below the result. Click a thumbnail to show that image in the preview; it is the one inserted by "Insert into Panel" (the first image is selected at first). All generated images are also kept in the save folder below.

Generated images are saved automatically in this ComfyUI folder:

```
ComfyUI/output/cc_nanobanana/
```

### Keeping a character consistent with reference images (I2I)

In manga, the same character must appear in many panels. Adding reference images in "Image-to-Image" on the right lets you generate while showing them, which helps keep a character's look consistent.

1. First, make one full-body picture of Mike.
   ```
   calico cat girl character, cafe waitress apron, full body, white background, manga style
   ```
2. In "Image-to-Image" on the right, press "Add Images" to add the picture of Mike (up to 14 images; you can also drag and drop images from your PC here).
3. Describe the scene in the Positive Prompt on the left and generate.
   ```
   the character in the reference image is making coffee at the counter, manga panel, monochrome
   ```

> **Tip**
> Gemini's image generation has no setting that controls "how much to change from the original" as a number. Adjust the strength of change through your prompt wording ("change only the pose", "keep the clothes", etc.).

### Extra features of Nano Banana 3 ("Feature:")

When the engine is Gemini API and you choose gemini-nano-banana-3 as the model, the "Feature:" selector appears.

| Feature | Description |
| --- | --- |
| Normal generation | Make a single image as usual (default) |
| Transparent background (cut out) | Make a PNG with a transparent background. Put an image in I2I and write something like "cut out only the girl" to get a cut-out |
| Layer split | Separate the background and the characters/objects into separate transparent PNGs. Where the characters were, the background is filled in. With an image in I2I, the prompt may be empty |
| Generate as SVG (vector) | Make text and lines as SVG (vector). Good for logos and hand-drawn lettering |
| Upscale (2K/4K/8K) | Enlarge the image in I2I to the "Output Size:" |
| Mask edit (change only the painted area) | Redraw only the area painted on the first I2I image, as instructed (explained in the next section) |

Below the result, buttons that match the feature appear.

| Button | What it does |
| --- | --- |
| Open as layers in the Image tab | Open the layer split result in the Image tab with the stacking kept (Chapter 9). If an image is being edited, you are asked whether it may be closed |
| Insert into panel as SVG | Insert the SVG into the selected panel (or overlay) as a group. You can move, resize and rotate it, and ungrouping it with "G-" splits it into parts (Chapter 6, 6-3) |
| Save SVG | Save the SVG as a file |

> **Tip**
> When you ask for SVG, an editable SVG and a PNG for checking come back as a pair (this is how the Gemini API works). The PNG may differ slightly from the SVG, for example in the shape of the letters. What is inserted into a panel or saved is the SVG. For photo-like pictures, the SVG contains images for each layer rather than shapes.

> **Caution**
> Layer split and SVG take tens of seconds per run. 8K costs more per image and takes longer. When the engine is "ComfyUI native node", Nano Banana 3 cannot be used.

### Redrawing only the painted area (mask edit)

To fix only part of a picture, such as "change just this cat into another character" or "change only what she is holding", use "Mask edit (change only the painted area)" in "Feature:".

1. Set the engine to Gemini API and the model to gemini-nano-banana-3, then choose "Mask edit (change only the painted area)" in "Feature:".
2. Put the picture you want to fix in the **first** slot of "Image-to-Image" on the right.
3. Press "Paint mask" under "Feature:", paint the area you want to change in red, and press "Done". "Set (first image)" is shown.
4. Write how the painted area should change in Positive Prompt, and press "Generate Images".
   ```
   Replace the cat in the painted area with a red teapot
   ```

On the "Paint mask" screen you can do the following.

| Control | What it does |
| --- | --- |
| Brush / Rectangle / Eraser | Brush paints where you drag. Rectangle paints the area you drag over. Eraser removes paint. The selected tool has a red outline |
| Size | Change the width of the brush and the eraser |
| Undo (Ctrl+Z) | Undo one painting step |
| Invert | Swap the painted and unpainted areas |
| Clear | Remove all paint |
| Cancel (Esc) | Close without changing the mask |

The second and later images are sent as reference images. For example, put a picture of a character in the second slot and write "Replace the cat in the painted area with the character from the second image" to draw that character into the picture.

"Keep the original image outside the painted area" (on by default) places only the painted area of the generated picture over the original. The result is the same size as the original, and the quality of the unpainted area does not change.

> **Tip**
> - Paint a little wider than the exact shape of the thing you want to change, so that it blends with its surroundings. When you change it into something larger, paint enough room for the new size.
> - If the border is noticeable, paint a slightly larger area, or turn off "Keep the original image outside the painted area" and compare.
> - Removing the first image also removes the painted mask.
> - The "Resolution:" setting is not used. The size and the aspect ratio are adjusted automatically. Transparent parts of the original are sent as white.

### Sending a mask from the Image tab

While you are fixing a picture in the Image tab, you can use the mask you made there for mask edit. Masks made with Shape, SAM3 and so on work as well as the Paint brush, which helps when you need a detailed shape. Workflow Studio is not needed.

1. Open the picture in the Image tab, press "🎭" (Mask) in the toolbar, and paint the area you want to change (Chapter 9).
2. Press "Nanobanana+" in the options bar.
3. The Nanobanana+ tab opens. The picture and the mask are in the first I2I slot, the model is gemini-nano-banana-3, and "Feature:" is "Mask edit (change only the painted area)".
4. Write how the painted area should change in Positive Prompt, and press "Generate Images".

Pressing "Nanobanana+" alone does not generate anything and costs nothing.

> **Tip**
> - The selected mask layer is used. When another kind of layer is selected, the frontmost visible mask is used.
> - While "Invert" is on, the unpainted area is the one that changes. "Blur" only affects the display, not the mask that is sent.
> - If the I2I input already has images, you are asked before the first one is replaced. The second and later images stay as references.
> - If the engine is the ComfyUI native node, you are asked before switching to the Gemini API. This setting is shared with Semi-Auto Manga and the Auto tab.

### Keeping a history

Turn on "Automatically add to history on generate" to record the date, model, prompt, and so on for each generation. Even when it is off, press "Add to History" on a result to record only the ones you like. View records in the "History" sub-tab.

> **Tip**
> History is appended one entry per line to `ComfyUI/output/cc_nanobanana/history.jsonl`. It cannot be deleted inside the app; to remove an entry, open this file in a text editor and delete the line.

## 10-5 Working with Workflow Studio

With ComfyUI-Workflow-Studio (Workflow Studio below) installed, you can generate images with your own ComfyUI. From Comic Creator you can direct the generation while looking at pages and panels.

> **Caution**
> How to use Workflow Studio, and preparing models and workflows, are not covered in this book. Make sure Workflow Studio can generate images first.

### "Generate" in the Layout tab

Press "✨Generate" (to the right of "⊕") in the Layout tab's control bar to open the generation window.

| Item | Description |
| --- | --- |
| Target | Selected Image / Whole Page / Selected Tab (table below) |
| Prompt tabs | "Overall" plus tabs for each panel. Each panel can have its own prompt |
| T2I | When on, generate from text only, without using the current image. Off (default) regenerates from the current image (I2I) |
| Denoise | For I2I, how much to change from the original (higher = more change) |
| batch | Shown only for "Whole Page". When on, generates panel by panel |
| Run | Start generating |

| Target | Prompt used | Where the result goes |
| --- | --- | --- |
| Selected Image | "Overall" tab | Added as a new image |
| Whole Page (batch off) | "Overall" tab | Added to the overlay at full page size (for rough checks) |
| Whole Page (batch on) | "Overall" + each panel's tab | Added to each panel at full panel size |
| Selected Tab | Only the selected panel's tab | Added to that panel at full panel size |

> **Caution**
> For every target, the original image is not deleted; the generated image is layered on top. Delete original images you no longer need in the layer panel.

### Trying it on the sample: regenerating panel by panel

Let's make the three panels of page 1 with a prompt for each panel.

1. Open "Generate", choose "Whole Page" as the target, and turn on "batch" and "T2I".
2. In the "Overall" tab, describe the mood of the whole work.
   ```
   manga style, monochrome, cafe interior, morning
   ```
3. In each panel tab, describe the scene.
   ```
   Panel 1: wide shot of an empty cafe before opening
   Panel 2: a calico cat girl in an apron wiping the counter
   Panel 3: the door opens, surprised cat girl
   ```
4. Press "Run". The panels are generated in order, starting with panel 1, and inserted.

To redo only a panel that did not turn out well, choose "Selected Tab" as the target, select that panel's tab, and press "Run".

> **Tip**
> If you create a script with "Auto" in Chapter 11, "Fetch from Auto" fills each panel tab automatically with the scene descriptions and acting directions from the script.

> **Tip**
> In "Workflow Settings" at the bottom of the window, specify workflow file names for I2I and T2I so that the workflow is loaded automatically for each generation. If not specified, the workflow currently open in Workflow Studio is used.

### Partial fixes in the Image tab

In the Image tab you can use Workflow Studio to redraw only part of an image with AI (Chapter 9).

| Feature | Where | Description |
| --- | --- | --- |
| I2I | Right panel of the Select tool | Regenerate from the whole image (All) or the selected layer (Layer). The result becomes a new layer |
| Inpaint | Mask tool | Redraw only the area painted white in the mask |
| Outpaint | Mask tool | Add margins on any side and draw beyond the image's edges |

Example: if Mike's hand looks wrong, paint around the hand with the Mask tool, choose "Inpaint", enter something like "cat paw holding a coffee cup", and press "Run".

### Other integrations

| Feature | Description |
| --- | --- |
| "workflow studio" tab | Shows the Workflow Studio gallery. "ws reload" reloads it; "Open ws in new tab" opens it in a separate tab |
| "wsI2I" in the Image tab | Sends the current image to Workflow Studio's I2I input. Press "Send CC (Image)" in the Workflow Studio gallery to bring the result back to the Image tab (as a new layer if you are working on layers, otherwise as a new canvas). Needs Workflow Studio v0.8.11 or later |

### Writing prompts in your own language (prompt translation)

With Workflow Studio v0.9.10 or later, prompts written in Japanese (or another language) can be translated into English by the Workflow Studio translator (a translation model running in Ollama on your own PC; PLaMo 3 Translate by default) before they are sent. Prepare and set up the translation model in the Workflow Studio settings (not covered in this book). Turn it on or off on the Comic Creator side with "Prompt Translation (Workflow Studio)" in the "Settings" tab (Chapter 13).

What is translated:

- **"Generate" in the Layout tab**: Positive / Negative (including the panel tabs)
- **I2I, Inpaint, and Outpaint in the Image tab**: Positive / Negative
- **"Batch-generate images (T2I / I2I)" in the Script tab (Chapter 11)**: Positive / Negative and each panel's image prompt
- **"Local" mode of the Nanobanana+ tab (10-7)**: Positive Prompt / Negative Prompt
- **Image generation in the Auto tab and Auto Layout (when the engine is Local; Chapter 11)**: the image prompt
- **MOSS-Image tab (10-6)**: the prompt and the box descriptions (captions)

There are two ways to use it.

- **🌐 button**: press the 🌐 (globe) under a field to replace its text with the English translation right away. "Original" puts back the text from before (Ctrl + Z also works).
- **Translate automatically when generating** (on by default): when you generate, only what is sent is translated. The fields keep your own text. When panels are generated one by one, all panels are translated in one go before generation starts.

Prompt syntax such as commas, `(word:1.2)`, `<lora:...>`, `{a|b}`, and `BREAK` is kept, and only the parts in your own language are translated. Text inside 「」『』 is not translated either, so you can write text you want drawn in the image, such as the words on a sign, inside those brackets.

> **Caution**
> If translation fails, generation is stopped so that untranslated text is not sent ("Prompt translation failed, so nothing was generated"). Check the Workflow Studio translation settings and that Ollama is running.

> **Tip**
> Nanobanana (Gemini) understands other languages as they are, so it is not translated (no 🌐 appears). If you mix prompts in several languages, set the source language to "Auto" in the Workflow Studio translation settings.

### Using it alongside Ollama

If you write scripts with a local AI (Ollama) while also generating images, GPU memory (VRAM) can run short. In the "Settings" tab, "VRAM Management (Ollama)" can unload Ollama's models before image generation (Chapter 13).

## 10-6 Making a Whole Page in the MOSS-Image Tab

The "MOSS-Image" tab generates images on your own PC with MOSS-Image, an image model that ComfyUI itself supports. It needs no Comfy credits and no API key.

Its main feature is the "layout editor". You place boxes for "Object", "Character", and "Text" in the image to say what goes where. Because you can even fix where Japanese dialogue and sound effects go, you can generate a whole page (panel layout and dialogue) at once.

### What you need

- A ComfyUI that supports MOSS-Image (an older ComfyUI shows "ComfyUI is too old (please update)"; update ComfyUI)
- The model files placed in ComfyUI

| Kind | Where | Example file |
| --- | --- | --- |
| Diffusion model | `ComfyUI/models/diffusion_models/` | `moss_image_sft_int8_convrot.safetensors`, etc. |
| Text encoder | `ComfyUI/models/text_encoders/` | `qwen3.5_9b_w4a8_gptq.safetensors` |
| VAE | `ComfyUI/models/vae/` | `flux2-vae.safetensors` |
| LoRA (optional) | `ComfyUI/models/loras/` | DMD 8-step for fast generation, etc. |

A status line at the top of the tab shows one of "MOSS-Image: ready", "model not found", "ComfyUI is too old (please update)", or "cannot reach ComfyUI". After adding models, press "Reload model lists".

> **Tip**
> Check the model's distribution page for file names and where to get them; this book does not cover that. English and Chinese are MOSS-Image's officially supported languages; Japanese is outside official support, so the text in a box may not always come out accurately. Check the result after generating.

### The screen

- **Far left**: the asset panel ("L", saved layouts). The button at the top opens and collapses it (see "Saving layouts" below).
- **Left**: the layout editor, where you draw boxes to place objects, characters, and text.
- **Middle**: three tabs, "Prompt", "JSON", and "Model / Sampler".
- **Right**: the generate button, the seed, the results, and the buttons that place an image in the page.

### Your first image: generate a whole page

1. In the "Layout" tab, open a page that already has its dialogue.
2. Open the "MOSS-Image" tab. In "Target" on the middle "Prompt" tab, set Mode to "Whole page".
3. Press "Import panels from current page" on the left. The page's panels come in as "Object" boxes, and the canvas changes to the page's aspect ratio (about 2MP).
4. Press "Import balloons and lines". Balloons with dialogue come in as "Text" boxes.
5. In "Prompt", describe the whole image (English is recommended; with prompt translation (10-5) you can write in your own language and have it translated into English or Chinese).
6. Press "Generate Images" on the right.
7. When the result appears, press "Layout overlay". The image goes into the full-page overlay. To fix details, send it to the Image tab with "Open in Image tab".

> **Tip**
> To keep text from being drawn in the image, check "Generate with text disabled" under "Generate Images". It leaves the layout's text boxes in place and just does not send them when generating. Words such as "cover", "magazine", or "typography" in the overall prompt make text more likely to be drawn.

> **Tip**
> For speed, choose "Fast DMD 8-step" as the preset in the "Model / Sampler" tab (a LoRA is required). The standard preset uses 50 steps and takes longer.

### Generation modes

- **Whole page**: generates the whole canvas as one image and places it over the page (the layout specifies every panel and text).
- **Per panel**: generates for each chosen panel at that panel's aspect ratio and places it in that panel. You can enter content for each panel (English recommended).
- **Free size**: generates only, without placing.

### Using the layout editor

Choose what to draw under "Draw as": Object (green), Character (pink), Text (light blue), or Panel (yellow), then drag on the canvas to draw a box.

- **Drag on an empty spot**: draw a new box of the chosen kind.
- **Drag a box's edge, number, or the inside of the selected box**: move it.
- **Drag a box's corner**: resize it.
- **Shift + click a box (without dragging)**: add it to (or remove it from) the selection. Selected boxes can be moved together.
- **Drag inside an unselected box**: draw a new box on top of it (so you can put a dialogue box over a panel).
- **Click inside an unselected box**: select it.
- **Shift + drag**: always draw a new box.
- **Delete key**: delete the selected box.
- **Ctrl + Z (or the "Undo" button)**: bring back deleted boxes.

"Bring to front", "Bring forward", "Send backward", and "Send to back" change the stacking order (the first and last jump straight to the top or bottom). "New", to the left of "Draw as", removes every box and starts a blank layout. When you select a box, "Selected item" appears in the middle where you can edit its type, caption (English recommended), and more.

### Only moving boxes: "Select"

Choose "Select", the leftmost option under "Draw as", and dragging (even Shift + drag) no longer draws new boxes. This prevents drawing a small box by accident when you meant to move one.

- **Drag inside a box**: move it, even if it is not selected.
- **Drag a box's corner**: resize it.
- **Click an empty spot**: clear the selection (no box is drawn).

To draw again, choose "Object", "Panel", "Character", or "Text". The choice is saved in the browser and kept the next time you open the tab.

### Undoing a delete

"Undo", to the right of the delete button (or Ctrl + Z), brings deleted boxes back to their original position and stacking order. You can go back up to 30 steps.

- It covers boxes removed with the delete button, the Delete key, "New", and "Clear Imported".
- Only deletions are undone. If you moved other boxes after deleting, those moves stay.
- Importing (such as "Import panels from current page") or sending from the OCR tab clears the earlier deletions from the undo history.
- The undo history is lost when you reload the page.

### Zooming the view

The layout editor canvas is shown inside a view of fixed height. At first the whole canvas fits in the view (100%). When you draw or move small boxes, it is easier to zoom in first.

- **"−" / "+" buttons**: zoom out / zoom in
- **"Fit" button**: return to the whole view (100%)
- **Ctrl + wheel**: zoom in or out around the cursor
- **Drag with the middle button (wheel)**: move the visible area
- **+ / - / 0 keys**: zoom in, zoom out, fit (not while typing text)

While zoomed in, you can still draw, move, and resize boxes as usual.

### Text boxes

- Right after you draw a "Text" box, you can type directly into it. Finish with Esc, Ctrl+Enter, or a click outside (Enter adds a line break).
- Press a text box twice quickly to edit it again.
- You can set the font size (px on the image). The box fits the typed text (an approximation).
- The "Horizontal / Vertical" toggle next to "Text" sets the writing direction of boxes you draw next. To change it after drawing, use "Writing" in "Selected item".

> **Tip**
> MOSS-Image has no setting for vertical writing, so for a vertical box an English instruction is added automatically to the end of its caption. You can check it in the JSON tab.

> **Caution**
> A "Text" box with no text is not sent when you generate (sending it can make a lined-paper-like patch appear in that spot). It is shown faintly with a dashed outline.

### Importing from the page

- **Import panels from current page**: brings in the open page's panel frames. If "Import panels with the panel label" is checked they become "Panel" (yellow); otherwise "Object".
- **Import balloons and lines**: brings in balloons with dialogue as "Text" boxes sized to the balloon outline, keeping the balloon shape (normal, thought, shout, etc.), vertical writing, and font size.
- **Also import text without a balloon** (on by default): also turns text placed with the Text tool, outside any balloon, into "Text" boxes.

Notes on importing:

- Imported boxes are arranged in reading order (top to bottom; within a row, right to left).
- Importing again replaces only the boxes imported before; boxes you added yourself stay.
- "Clear Imported" removes only the imported panel, balloon, and dialogue boxes; boxes you drew yourself stay. Panel boxes imported by an older version are not removed; use "New" in that case.
- If the canvas aspect ratio differs from the page, you are asked whether to fit the canvas and scale existing boxes too.
- Editing the text of an imported box does not shrink the box ("Fit the box to the text size" is off).
- Rotated text is imported as the outer rectangle of the rotated shape, because MOSS-Image boxes cannot express rotation.
- The caption of text outside any balloon is always "narration". It used to be a sound effect for 6 characters or fewer, which mislabeled names and the like, so that guess was removed. To have something drawn as a sound effect, add that in English to the caption in "Selected item".

### Saving layouts (asset panel "L")

You can save a layout under a name and load it later. Saved layouts are listed in "L" of the asset panel at the far left.

1. Press "▶" on the narrow strip at the far left to open the asset panel.
2. Enter a name in the field at the top and press "Save". An empty name becomes "Layout 1" and so on. If the name already exists, you are asked whether to overwrite it.
3. To load one, click its card to select it and press "Load into editor" (double-clicking the card also loads it).

What is saved and loaded:

- **Boxes**: object, character, text, and panel boxes, with their descriptions (captions), text, font size, and writing direction
- **Canvas size**: width and height
- **Writing direction**: "Horizontal" / "Vertical" (the direction for boxes you draw next)
- **Overall prompt**: the whole-image description in the "Prompt" tab

Each card shows the box arrangement in the kind colors (object = green, character = pink, text = cyan, panel = yellow). The "×" on a card deletes it.

> **Caution**
> Loading replaces every box in the editor (you are asked first when there are boxes). Save the current layout first if you want to keep it. Loading cannot be reverted with "Undo".

> **Tip**
> While the asset panel is open, the generate column on the right is hidden so the layout editor gets more room. To generate, collapse the panel with the button at the top and the generate column comes back. The open/closed state is remembered.

Saved layouts are stored in the browser and are included in the backup in the "Settings" tab (Chapter 13).

When you have many saved layouts, you can rename them and sort them into groups in the "Layouts" sub-tab of the "Page" tab (Chapter 5, 5-4). Grouped layouts are also shown folded by group in the asset panel "L" (press "▶" to open a group; groups start folded). Layouts without a group are listed below the groups.

### Creating a layout with AI

Describe the picture you want in words, and the AI creates the layout editor boxes (object, character, text) and the overall prompt. Both rough requests like "a magazine cover" and detailed ones that fix positions and counts work.

1. Set the picture size with "Size" under "Target". The AI makes the layout at this size.
2. Open "Create layout with AI" in the "Prompt" tab.
3. Choose "Gemini" or "Local" in "AI engine", then choose the model next to it.
4. Write the picture you want in "Request".
5. Press "Create layout". The elapsed seconds are shown while it works; when it finishes, the boxes appear in the editor and the "Prompt" field is rewritten.

Examples of requests:

- **"A magazine cover"**: the AI comes up with cover-like boxes such as the magazine name, headlines, and a person. It also writes the text (magazine name, headlines)
- **"Title "ABC" at the top, three rows below, each with a face and a subtitle alternating left and right, vertical text "Good morning" on both sides"**: the boxes follow the positions, counts, order, and writing directions you wrote. Text in quotes is used as is

AI engines:

- **Gemini**: the default model is gemini-3.5-flash (about 10-20 seconds per run). The API key is shared with Nanobanana (10-3). It is charged by usage. Gemini 4 models also let you choose a "Thinking level" (Chapter 11, 11-4)
- **Local**: a local LLM such as Ollama. The connection uses the "Auto" tab settings (Chapter 11, 11-4). For detailed requests, a 9B or larger model with "Thinking mode" is recommended (tens of seconds to about 2 minutes). The model is unloaded from VRAM afterwards

> **Caution**
> Creating replaces the boxes and the overall prompt in the editor (you are asked first when there are boxes). "Undo" cannot bring them back, so save any layout you want to keep first.

> **Tip**
> - The text the AI writes (titles, headlines, etc.) is in the same language as your request. The box descriptions (captions) are written in English.
> - The AI answer is not used as is: boxes that stick out of the canvas are moved inside, and text boxes are shortened to fit their text before loading (a vertical text box that is too long makes MOSS-Image draw the same text over and over).
> - You can move the created boxes and edit their text like any other box. Save the layout in the asset panel "L" if you like it.
> - The result changes a little each time, even with the same request. Press the button again if you do not like it.
> - Small local models may not follow detailed requests (alternating, vertical text on both sides, and so on). In that case use Gemini or a larger model.

### Drawing the same character with character reference (SnapRef Moss)

Register reference pictures of a character (up to four), and that character can be drawn with the same look in any number of panels and pages. No LoRA training is needed. Use the "Character reference (SnapRef Moss)" section on the middle "Prompt" tab (from v1.75.0).

**Setup**: install the third-party adapter "SnapRef Moss" (Apache-2.0) in ComfyUI.

1. From `0ppxnhximxr/SnapRef-Moss-v4` on Hugging Face, copy the folder `comfyui/ComfyUI-SnapRef-Moss` into `ComfyUI/custom_nodes/`. If you have the older PRE1 node, move it out of `custom_nodes` first.
2. Put the weights `snapref_moss_v4_fp8.safetensors` (740 MB) in `ComfyUI/models/snapref_moss/`. `snapref_moss_v4.safetensors` (2.9 GB) gives nearly the same pictures.
3. Restart ComfyUI and press "↻" in the section.

The v4 weights work from v1.92.0. The older PRE1 weights (`snapref_moss_v1_pre1.safetensors`) still work; when you have both, choose one in "Weights:".

> **Caution**
> The similarly named SnapRef v1, v2 and v3 are for a different model, Anima. They do not work with MOSS-Image.

Without it, the section says "Character reference needs SnapRef Moss (ComfyUI-SnapRef-Moss) installed". Automatic background removal of the reference pictures needs `onnxruntime` in ComfyUI's Python (it works without it, but the background can leak in).

**Registering a character**

1. Press "Manage…".
2. Create a character with "Add" and fill in "Name (for display; not added to the prompt)" and "Appearance description".
3. Add reference pictures ("Choose files", drag and drop, or paste with Ctrl+V). For each picture you can choose "Face", "Full body" or "Other" and a "Weight".
4. Change "Strength" and "Fidelity" if needed. Changes are saved automatically.

To try it first, press "Samples" under the list. "Pochi" (an astronaut Shiba Inu) and "Mike" (a mission control cat), the characters of the Auto tab "Sample", are added with reference pictures (face and full body) and appearance descriptions (from v1.77.0; nothing is added when a character with the same name exists).

- **Reference pictures**: up to four, of the same character only. A face close-up plus a full-body picture works best (with the face alone, small items such as ribbons tend to go missing). Transparent PNGs work too.
- **Appearance description**: write it without the name, as a sentence that describes that one person on its own (for example "A girl with a black bob haircut, a red ribbon, wearing a navy sailor school uniform."). When prompt translation is on, it is translated into English.
- **Strength**: how strongly the reference works. 1 is standard, 0 means no reference, up to 2.
- **Fidelity**: 1 keeps the details of the pictures. Lower it to about 0.75 to change the outfit with the prompt (too low and the character drifts).
- **Black point for monochrome**: used only with "Draw in black and white". Areas darker than this become solid black (default 0.20). Check it with "Preview monochrome conversion".

**Generating**: choose a registered character in "Character:" and press "Generate Images" as usual. The referenced character is drawn from the pictures without describing them in the prompt. It works in every mode (Whole page, Per panel, Free size), and the composition follows the layout and the prompt. Generation takes about 1.1 times as long as without a reference.

- **Also add this character's appearance description to the prompt**: sends the appearance description as well as the pictures. Turn it on when small items go missing.
- **Characters referenced together (v4)**: the ticked characters are drawn from their pictures too, up to four in all (three when a style is borrowed).
- **Borrow an art style (v4)**: takes only the linework, colors and shading of another picture.
- **Characters added by description only**: the appearance descriptions of the ticked characters are added to the prompt (no pictures are used). Use this for people without a reference.
- **Draw in black and white**: turns the reference pictures into line art with screentone, adds a monochrome instruction to the prompt and color words to the negative prompt.

**Referencing several characters at once** (v4 weights)

1. Choose the first character in "Character:".
2. Tick the others under "Characters referenced together".
3. In the prompt, say where each person is and what they are doing (for example, the girl on the left points at the sky and the boy on the right laughs, holding an ice cream).

One picture per character is used: the "Full body" one, or the first one if there is none. Register a full-body picture for each. Everyone's appearance description is added to the prompt automatically.

> **Caution**
> If a character has no appearance description, outfits, accessories and faces tend to swap. Fill it in for everyone. Fidelity is shared by all of them; the lowest value is used.
> With PRE1 weights, only one character per generation follows a reference. Describe other people with "Characters added by description only" or in the prompt, or use "Choosing a character per panel" below.

**Borrowing an art style** (v4 weights): choose a sample picture with "Picture…" and turn on "Borrow an art style". Only the linework, colors and shading are taken, not the person in the picture. You can also use it without choosing a character. The picture is kept for next time.

> **Point**
> Anime and manga art works best as the sample. The effect is clear with the Base model (around 28 steps) and weaker with fast settings such as DMD. If it is too weak, raise "Strength" or also name the style in the prompt. Very high values can mix in features of the person in the sample.

> **Point**
> Color reference pictures add color even on a black-and-white page. For black-and-white manga, turn on "Draw in black and white". Converting to line art and tone needs `comfyui_controlnet_aux` and `comfyui-mangascreen` in ComfyUI (without them the pictures are made grayscale, and the look leans toward cel shading). Colors named in the prompt or the layout captions (for example "pink background") stay in color (color words in character descriptions are turned into shades of gray automatically); remove those words for a fully black-and-white result.

**Choosing a character per panel** (Per panel mode): in the "Per-panel content" list, choose the character for each panel from the drop-down under the panel name.

- **Tab character** (default): drawn with the settings of the Character reference section (including characters referenced together or added by description only).
- **A registered character**: drawn with that character only (its pictures and appearance description).
- **None (no reference)**: drawn with neither a reference nor an appearance description.

The black-and-white setting applies to all panels. The per-panel choices are not saved (they go back to "Tab character" when you reopen Comic Creator).

> **Point**
> Registered characters are included in the backup on the Settings tab (Chapter 13). Image generation in the Auto tab also uses the character whose name matches the speaker (Chapter 11, 11-6).

### Seed behavior

- **Random** (default): a different seed every time. The value in the box is not used.
- **Fixed**: uses the value in the box, so the same settings give a similar result.
- **Increment per run**: starts from the value in the box and goes up by one each time you generate.

The seed actually used under Random is shown as "Last seed". If you like a result, press "Fix this seed" beside it to switch to Fixed.

### Other settings

- Check "Enhance the prompt" to have the ComfyUI text encoder (LLM) rewrite a short idea into a detailed English description before generating. It suits trying a short phrase. It does not work in "Whole page" mode with layout boxes (it would break the box specification), and the rewritten text is not shown on screen.
- The middle "JSON" tab shows what is actually sent (the layout JSON). Check "Edit the JSON directly and send it" to send hand-written JSON as it is (the layout is ignored).
- The "Model / Sampler" tab has presets (Standard, Light, Fast DMD 8-step, Fast Turbo 4-step) and the model, LoRA, steps, CFG, and so on.
- Generated images are saved in ComfyUI's `output/cc_moss/`.
- Settings and the layout are saved in the browser and come back when you reopen the tab.
- When prompt translation (10-5) is on, the prompt and the box descriptions (captions) are translated when you generate. "Text to draw" (the content of text boxes) is not translated. The target language is English (default) or Chinese (Simplified), chosen in the "Settings" tab (Chapter 13). Nothing is translated when "Edit the JSON directly and send it" is used.
- "VRAM Management (Ollama)" in the Settings tab (Chapter 13) also works before MOSS-Image generation.

## 10-7 Local Mode in Nanobanana+

Choose "Local" in the "Nanobanana / Local" switch at the top of the "Nanobanana+" tab to generate on your own PC's ComfyUI with a workflow you saved in Workflow Studio. You use the same screen as Nanobanana (prompt, reference images, results, "Insert into Panel"). No Gemini API key is needed.

> **Caution**
> Local mode needs Workflow Studio (a version that supports this feature) and a workflow that can generate images. This book does not cover how to build workflows or where to get models.

### Registering a workflow

1. Choose "Local" at the top of the "Nanobanana+" tab.
2. Press the "⚙" (gear button) that appears next to it.
3. Choose a label (for example, Flux.3 Klein) and a workflow saved in Workflow Studio, then press "Add". You can register several.
4. Press "Close" and choose the workflow you want in the dropdown.

You can register Image Edit workflows that have LoadImage nodes for the input images (for example, Flux.3 Image Klein or Qwen Image 2.1). What you register is stored in the browser.

### How to use it

1. Write the Positive Prompt on the left.
2. Put the reference (source) images in "Image-to-Image" on the right. In Local mode you can add **as many images as the workflow can use** (the limit is shown as "(count/limit)" next to the "Image-to-Image" heading).
3. Press "Generate Images". Results are saved to the same `ComfyUI/output/cc_nanobanana/` as Nanobanana and can be used with "Insert into Panel".

In Local mode, the prompt translation 🌐 (10-5) appears under the Positive Prompt and Negative Prompt (it does not appear in "Nanobanana" mode).

Reference images go into the workflow's image inputs in order, starting from the first.

- **Qwen Image 2.1 (up to 10 image inputs)**: up to 10 images. The inputs are added or removed automatically to match the number of images you add (you can also use a single image, for example to replace one picture).
- **Workflows with a fixed number of image inputs (such as Flux.3 Image Klein)**: up to that number. Extra images are not used and a warning appears.

> **Tip**
> Even if the registered workflow has only two image inputs (for example, a workflow labeled "Qwen2.1 (2 images)"), a Qwen Image 2.1 workflow also uses the third and later images.

### Basic settings and seed

- **Batch size**: the number of images per run. With several images, the seed goes up by 1 for each image.
- **Image size**: workflow default / preset / custom.
- **Steps, CFG, sampler, scheduler, Denoise**: left on "default" or blank, the workflow's own values are used.
- **Seed**: Random / Fixed / Increment per run (the same as the MOSS-Image tab). "Last seed" and "Fix this seed" let you reproduce a result you like.

> **Caution**
> Some workflows ignore the image size and similar settings. For example, Flux.3 Image Klein decides the output size from the input image. The prompt, images, Steps, CFG, and seed still take effect.

In "Nanobanana" mode you see the model, resolution, API key, history, and so on; in Local mode they are hidden (the seed appears only in Local mode).

## 10-8 Reading Text and Positions from an Image in the OCR Tab

The "OCR" tab reads the text in an image and lists it together with its position (a box). It works on magazine covers and posters as well as manga pages. You can send the result to the MOSS-Image tab as a layout, or insert it as text in the Layout tab or the Image tab.

Text and box detection use models running in Ollama (a local AI). No cloud API key is needed.

### What you need

- Ollama running (set its address in "URL" on the screen; the default is your own PC)
- A model that reads text. Install it like this (choose it in "OCR model:" on the screen).

  ```
  ollama pull maternion/LightOnOCR-3:4b
  ```

- A vision-capable model for "layout detection" (default: `gemma4:e4b`), used to find panels, characters, balloons, and so on.
- (Optional) For more accurate panel and balloon boxes, the ComfyUI custom node "ComfyUI-WeVisOne-VL" and the `wevisone_vl_4b_*.safetensors` weights (see "Layout detection engine" below).
- To read vertical and decorative text more accurately, a model for re-reading (optional; see "Re-read" below).

- (Optional) To read tables in an image, a "table model" that reads rows and columns (see "Reading a table and pasting it into Excel" below).

  ```
  ollama pull hf.co/PaddlePaddle/PaddleOCR-VL-1.6-GGUF
  ```

The left end of the top bar shows "OCR: ready", "OCR: no OCR model found", or "OCR: cannot reach Ollama". After installing a model, press "Reload models".

### The screen

- **Top bar**: connection status, "Mode", "Run detection", the result message, "Reload models", and "Send to MOSS-Image tab". It stays at the top when you scroll.
- **Left**: the image to read and the detected boxes. Drop an image here (or paste with Ctrl+V).
- **Upper right**: the settings (models, re-read, table model, judging, whole-image read, overall prompt, classes to detect).
- **Lower right**: the list of results, copy buttons, and "Options for sending to MOSS-Image".

Since v1.94.0, "Mode", "Run detection", and "Send to MOSS-Image tab" are in the top bar instead of the right column.

### Your first read

1. Drop an image on the left (you can also use "Open image").
2. Choose a "Mode" in the top bar that fits the image (if unsure, "Auto (recommended)").
3. Press "Run detection" in the top bar. Progress and the result message appear to the right of the button. After a while boxes appear on the image and the text is listed under "Results" on the right.
4. To fix a wrong reading, edit the text in the list. You can drag a box to move it and drag its corners to resize it.

### Fixing boxes: "Select" / "Draw" and "Undo"

The toolbar above the image has buttons for fixing boxes.

- **Select / Draw**: in "Draw", dragging on an empty spot draws a box of the "Draw type". In "Select", dragging never draws a box and a click only clears the selection (you can move and resize boxes in either mode). Changing the "Draw type" switches back to "Draw".
- **Delete**: remove the selected boxes (same as the Delete key). Shift + click selects several boxes.
- **Clear all**: remove every box.
- **Undo**: bring back boxes removed with Delete or Clear all (same as Ctrl + Z, up to 30 steps). Opening another image or running detection again clears the earlier deletions from the undo history.

Your choice of "Select" or "Draw" is saved in the browser.

> **Caution**
> The first model you use takes a while to load, and switching models can run GPU memory (VRAM) short. If "VRAM Management (Ollama)" in the "Settings" tab (Chapter 13) is on, other Ollama models are unloaded before detection.

> **Tip**
> The OCR tab image is also shown inside a view of fixed height. Use "−", "+", and "Fit" at the right end of the toolbar, Ctrl + wheel, middle-button drag, or the + / - / 0 keys to zoom, just like the MOSS-Image tab (10-6). Opening a new image returns the view to 100%.

### Modes

Choosing a "Mode" in the top bar switches the individual settings in the right column all at once. A short description of the mode appears to the right of the button (hover over it to see the full text if it is cut off). If you change an individual setting by hand, the mode switches to "Custom" automatically.

- **Auto (recommended)**: for when you cannot decide. If the aspect ratio is extreme it uses the tall mode; otherwise an AI looks at the image and chooses. If it cannot decide, it uses "Manga page". Experimental.
- **Manga page**: a manga page with panels. Besides text it detects panels, characters, balloons, and so on, and also runs re-reading, type judging, and the overall prompt.
- **Magazine cover / poster**: dense text over a colored background. Text detection only; if it fails, it retries automatically in grayscale. Also runs the whole-image read and the overall prompt.
- **Text only (document / sign)**: images where text is the main content. Text detection only, the fastest setup. Also runs the whole-image read.
- **Illustration (no text)**: pictures or photos without text. It does not read text; it creates boxes for panels, characters, faces, and objects, and an overall prompt.
- **Tall page (read in tiles)**: very tall pages (webtoons and the like). It splits the page vertically, reads each part, and merges the results.
- **Custom**: uses the individual settings as they are.

### What is detected and the box kinds

Each box has a kind (class). You can change it later with the selector at the left of its row in the list.

- **text**: the text itself. Detected by the OCR model.
- **balloon / sfx / caption**: frames that hold text (balloon, sound effect, caption). Detected by layout detection (a separate AI).
- **Table**: a table in the image. Detected by the OCR model and read as data with rows and columns (see "Reading a table and pasting it into Excel" below).
- **panel / character / face / object**: panels, characters, faces, objects (picture frames). Detected by layout detection.

"Classes to detect" chooses what layout detection looks for (text and tables are handled by the OCR model).

### Layout detection engine

Since v1.71.0 you can choose the "Detection engine" that finds panels, balloons, and so on.

- **Ollama VLM** (default): detects with the Ollama model chosen in "Detection model" (such as `gemma4:e4b`). Boxes also get descriptions (captions).
- **WeVisOne-VL (ComfyUI)**: runs WeVisOne-VL in ComfyUI. Panel, balloon, sound effect, and face boxes are accurate, but no descriptions (captions) are produced. A trial feature.

With WeVisOne-VL, choose the weights in "WeVisOne:" next to it. If they are missing, "WeVisOne-VL not found" is shown. With either engine, the text itself is read by the "OCR model". The overall prompt is still made by the "Detection model" (Ollama) even when WeVisOne-VL is chosen.

### Settings that improve accuracy

- **Re-read text boxes from crops with another model**: crops each detected text box and reads it again with another model. Strong on vertical and decorative text; takes time per box. `ollama pull hf.co/LunarOilRig/PaddleOCR-VL-manga-GGUF:Q4_K_M` (manga-tuned PaddleOCR-VL) suits this.
- **Re-read selected**: re-reads only the selected box (a toolbar button).
- **Judge crops with a decision model after detection (optional)**: a vision-capable decision model judges the kind of each text box (balloon / caption / sfx / text) and drops boxes with no text. For the decision model, `d3:4b` (`ollama pull d3:4b`) is recommended because it fits in GPU memory more easily; `clef-flash` is large and gets very slow when memory is short.
- **OCR preprocessing**: on dense images such as magazine covers, if OCR returns nothing or repeats the same words, it is retried once automatically in grayscale.
- **Whole-image read (Chat TE / ComfyUI)**: explained below.
- **Overall prompt**: describes the whole image in 2-3 English sentences. When ON, sending to MOSS-Image replaces its prompt with this text. You can edit it.

### Reading vertical text accurately with the whole-image read (Chat TE)

On images with many large vertical headlines, such as magazine covers, OCR models can miss text. "Whole-image read (Chat TE / ComfyUI)" helps here.

It uses the ComfyUI custom node "Chat TE" ([comfyui-chat-te](https://github.com/ketle-man/comfyui-chat-te)) to have an AI (Qwen3-VL) read all the text in the image at once. In a test on four magazine covers, the whole-image read picked up more vertical text than the OCR model. However, it returns **text only, without positions**. So its lines are matched to the OCR boxes and only the box text is replaced. Lines that match no box stay in this field.

1. Install Chat TE in ComfyUI (see Chat TE's own instructions).
2. In the "Whole-image read (Chat TE / ComfyUI)" section, check that "URL" holds your ComfyUI's address (the default is the ComfyUI you are using).
3. In "Model:", choose a Qwen3-VL-8B text encoder (or 4B if you have no 8B).
4. Check "Read the whole image with Chat TE and replace the box text" and press "Run detection". The model is loaded automatically if needed.

"Run whole-image read only" runs just the whole-image read on an image that is already loaded. The text it read appears in the field below (when there are no boxes, every line stays as it is).

> **Tip**
> In the "Magazine cover / poster" and "Text only" modes, this checkbox turns on automatically (it stays off if no Chat TE model is found).

> **Caution**
> The whole-image read loads a large model on the ComfyUI side. If Ollama models stay in GPU memory, loading can fail. It is safer to turn on "VRAM Management (Ollama)".

> **Caution**
> If the whole-image read model (Qwen3-VL-8B, about 10 GB) and an image-generation model such as MOSS-Image are in GPU memory at the same time, ComfyUI can stop with an error on a PC with about 12 GB of GPU memory (once it stops, nothing can be generated until you restart ComfyUI). Since v1.69.0 this is handled automatically, even when "VRAM Management (Ollama)" is off:
>
> - Before the whole-image read, the image-generation models loaded in ComfyUI are unloaded. If ComfyUI is generating, it waits until that finishes ("Waiting for ComfyUI to finish generating..." is shown).
> - When you generate images after a whole-image read, the read model is unloaded before generating. If you start generating during a whole-image read, generation waits until the read finishes.
>
> The first run after switching takes a few extra seconds to load models.

### Reading a table and pasting it into Excel

Since v1.94.0, a table in an image can be read as data with rows, columns, and merged cells. You can paste it into Excel with its merged cells and borders kept.

Two models read the table. The text comes from the "OCR model" (LightOnOCR) and the row and column structure from the "Table model" (the regular PaddleOCR-VL); the two readings are then compared.

1. Install the table model (`ollama pull hf.co/PaddlePaddle/PaddleOCR-VL-1.6-GGUF`). Then press "Reload models" and choose it in "Table model" under "Models (Ollama)" on the right. It is a different model from the manga-tuned PaddleOCR-VL used for re-reading.
2. Open an image that contains a table and press "Run detection". For a document image, the "Text only (document / sign)" mode works well.
3. The table appears under "Results" with its size (such as "5 rows × 4 columns") and a mark. Press "Check / edit table" to open a window that shows the original image next to the table.
4. Compare it with the original image, fix any mistakes, and press "Apply".
5. Press "Copy for Excel" in the list or in the "Check and Edit Table" window, then paste into Excel (Ctrl + V).

The marks in the results mean the following.

- **Match**: both models read the table the same way.
- **Check**: the two models disagree on which cells share a row.
- **Not cross-checked**: only one model read the table, for example because there is no table model.
- **Cut off**: the table is large and the reading may have stopped partway.

> **Caution**
> Even with "Match", both models may have made the same mistake. Always compare important content, such as figures and amounts, with the original image.

In the "Check and Edit Table" window you can edit the text directly. The row, column, and merge buttons act on the selected cell.

- **Yellow rows**: rows where the two models disagree.
- **Blue dotted underline**: a cell where a look-alike typo was corrected from the other reading. Hover over it to see the text before the correction. The correction itself can be wrong, so check it.
- **Orange wavy underline**: a cell whose text the two models read differently (left as is). Swap it with "Use the other text".
- **Add row below / Delete row / Add column right / Delete column**: add or remove rows and columns.
- **Merge right / Merge down / Unmerge**: join or split cells.
- **Switch to the other reading**: replaces the whole table with the other model's reading.
- **Undo**: takes back the last operation.
- **Copy for Excel**: copies with merged cells and borders. Ordinary numbers are pasted as numbers; `001`, `1-2`, `(20)`, and the like are pasted as text.
- **Copy TSV / Copy CSV / Copy Markdown**: copies in a text-only format. A checkbox chooses whether merged cell text is repeated in every cell.

If a table was not detected, choose "Table" in "Draw type", draw a box around the table, and press "Re-read selected".

> **Tip**
> - Large tables, over about 350 cells, may be cut off. Draw several boxes and re-read them separately.
> - Tables are not sent to MOSS-Image and cannot be used with "Insert text".
> - Pasting has been checked with Excel for Windows. If the result looks wrong in other spreadsheet software, try "Copy TSV".
> - Text that could be taken for a formula, such as text starting with `=` or `+`, is copied with a leading `'`.

### Using the results

- **Copy all text**: copies the text in reading order (top to bottom, right to left).
- **Copy JSON**: copies each box's position, kind, and text as JSON.
- **Send to MOSS-Image tab** (top bar): puts the result into the MOSS-Image layout as object, panel, character, and text boxes (10-6). The MOSS-Image layout is cleared before the result goes in (boxes you drew yourself are removed too). "Merge text into balloon / sound effect / caption frames" (under "Options for sending to MOSS-Image" at the lower right) chooses whether text inside a frame is combined into one. Tables are not sent.

Pressing "Insert" in the Layout tab's "Text" tool, or in the Image tab's text tool, opens the "Insert text" screen. Choose "OCR (text detected in the OCR tab)" as the source to insert the detected text as text at the positions of its boxes (Chapters 7 and 9).

> **Caution**
> MOSS-Image boxes removed by "Send to MOSS-Image tab" cannot be brought back with "Undo". Save any layout you want to keep in the MOSS-Image tab before sending (10-6, "Saving layouts").

> **Tip**
> The text and boxes are a temporary result for the current image. Finish what you need (send to MOSS-Image, copy, insert as text) before moving on to the next image.

> **Chapter summary**
> - Nanobanana ("Nanobanana" mode of the Nanobanana+ tab) generates with Google's Gemini API. Write `NANOBANANA_API_KEY` in `.env` and restart ComfyUI
> - When Nanobanana makes two or more images, "Insert into Panel" inserts the one you chose from the thumbnails. All images are also kept in `output/cc_nanobanana`
> - Adding reference images in "Image-to-Image" on the right helps keep a character's look consistent
> - With Workflow Studio, "Generate" in the Layout tab can generate panel by panel. The original image remains underneath
> - Inpaint and Outpaint in the Image tab fix parts or extend the image
> - "Nanobanana" in the Settings tab switches between the Gemini API and the native node (`COMFY_API_KEY`)
> - The MOSS-Image tab generates a whole page on your own PC, with boxes that say where objects, characters, and text go. Panels and dialogue can be imported from the page
> - In the layout, "New" removes every box and "Clear Imported" removes only imported ones. Stacking order can also be changed with "Bring to front" and "Send to back"
> - "Create layout with AI" lets the AI create the boxes and the overall prompt from a request. Saved layouts can be grouped in "Layouts" in the "Page" tab
> - The "Local" mode of Nanobanana+ generates with Workflow Studio workflows. With Qwen Image 2.1, the inputs grow or shrink to match the number of images you add (up to 10)
> - The OCR tab reads the text and positions in an image with Ollama models. For covers with lots of vertical text, replacing box text with the "Whole-image read (Chat TE)" helps. Results can be sent to MOSS-Image or inserted as text
> - In MOSS-Image and OCR, choose "Select" so that dragging never draws a box. Deleted boxes come back with "Undo" (Ctrl + Z)
> - When you use the whole-image read (Chat TE) and image generation one after the other, the models in ComfyUI are swapped automatically (the first run after switching takes a few extra seconds)
> - In MOSS-Image and OCR, zoom the image with "−" / "+" or Ctrl + wheel; "Fit" returns it to the full view
> - With Workflow Studio v0.9.10 or later, prompts in your own language can be translated into English with 🌐 or automatically when generating (text inside 「」『』 is kept)
> - MOSS-Image layouts can be saved under a name and loaded from "L" in the asset panel at the far left. While it is open, the generate column is hidden
> - The OCR tab can also read tables. Compare and fix them in "Check / edit table", then use "Copy for Excel" to paste them into Excel with merged cells and borders
> - OCR layout detection can also use WeVisOne-VL (ComfyUI). "Send to MOSS-Image tab" clears the MOSS-Image layout before adding the result

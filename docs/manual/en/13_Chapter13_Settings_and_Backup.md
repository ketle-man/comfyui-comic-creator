# Chapter 13 Settings and Backup

This chapter explains the items in the "Settings" tab and how to protect your works with backup and restore.

## 13-1 Settings Tab Items

The "Settings" tab has the following items, from top to bottom.

| Item | Description | Chapter |
| --- | --- | --- |
| Language | Display language (日本語 / English / 中文). The screen reloads when you switch | Chapter 2 |
| Theme | Choose the colors of the screen | Below |
| Tabs: show, hide and order | Hide or reorder the tabs at the top | Below |
| Backup & Restore | Save all data to a zip / restore from a zip | 13-2 in this chapter |
| VRAM Management (Ollama) | Unload Ollama's models before image generation to free GPU memory | Table below |
| Prompt Translation (Workflow Studio) | Turn on or off translating prompts in your own language into English before sending | Below, and Chapter 10 |
| MCP Server (AI agent integration) | Settings for using Comic Creator from AI agents such as Claude Code (off by default) | Below |
| Nanobanana | Nanobanana engine (Gemini API / ComfyUI native node), shared by the Nanobanana+ tab (Nanobanana mode), Semi-Auto Manga, and Auto | Chapter 10 |
| 3D Pose Editor | Editor opened by "🎛 Editor" in the Layout tab's 3D Pose (3D Pose Editor / VRM Pose Studio) | Chapter 12 |
| Eagle Settings | Eagle connection and auto-save | Chapter 12 |
| G'MIC Settings | Location of the G'MIC Qt executable | Chapter 12 |
| Inpaint Settings | Workflow used by Inpaint in the Image tab | Chapter 10 |
| Outpaint Settings | Workflow used by Outpaint in the Image tab | Chapter 10 |

### Theme

This setting chooses the colors of the screen (from v1.99.0). Besides "Standard (dark)" there are 13 themes, including light ones. Click a card and the colors change right away. The artwork on your pages and the images and PDFs you export do not change.

To use your own colors, open "Change colors". You can change six of them: background, panels, input boxes, borders, text, and the main color (buttons, selection). Secondary text and similar items are adjusted automatically so that they stay readable on the background. Your colors stay in place even if you choose another theme. To remove them, click "Undo color changes".

> **Tip**
> The screen inside the workflow studio tab uses the theme chosen in Workflow Studio itself. The PixiJS FX screen and the 3D text settings stay dark in every theme.

### Tabs: show, hide and order

You can hide the tabs you do not use and move the ones you use most to the front (from v1.99.0).

| What you want to do | How |
| --- | --- |
| Hide a tab | Uncheck it. Check it again to bring it back |
| Change the order | Drag the row, or click the up and down buttons on the right |
| Go back to the original state | Click "Reset to default" |

- When you open Comic Creator, the first visible tab opens.
- The "Settings" tab cannot be hidden.
- A hidden tab still opens when a button on another screen leads to it. It appears in the top row only while it is open.

The theme and tab settings are saved in the browser and are included in backups.

### VRAM Management (Ollama)

Using a local AI (Ollama) and image generation with Workflow Studio, MOSS-Image, or Nanobanana+ (Local) on the same PC can run GPU memory (VRAM) short. This setting makes Comic Creator unload Ollama's models right before generating images.

| Item | Description |
| --- | --- |
| Before generating | Do nothing (default) / Unload only as much as needed when free VRAM is below the target / Unload everything every time |
| Target free VRAM (GB) | How much to free in the "only as much as needed" mode |
| Unload all now | Unload the Ollama models currently loaded, right away |

Unloaded models are reloaded the next time they are used. Only Ollama on your own PC is affected (not LM Studio and others, nor ComfyUI's own models).

This setting also works in the OCR tab: before detection, before judging with a decision model, and before a whole-image read with ComfyUI's Chat TE (Chapter 10, 10-8).

Models that use no GPU memory (such as a prompt translation model running "CPU-resident") are not unloaded, because unloading them frees no GPU memory. The result of "Unload all now" says "Kept ... (CPU-resident, uses no VRAM)".

### Prompt Translation (Workflow Studio)

Settings for translating prompts written in your own language into English with the Workflow Studio translator before sending (how to use it: Chapter 10, 10-5). Requires Workflow Studio v0.9.10 or later.

| Item | Description |
| --- | --- |
| Status | "Available — model: ... (CPU-resident / GPU)", or "Not available: requires Workflow Studio v0.9.10 or later" |
| Use prompt translation | When on, a 🌐 button appears under the supported fields. Until you change it, it follows the Workflow Studio "Prompt Translation" on/off |
| Translate automatically when generating | On by default. Translates only what is sent when generating (the fields keep your text). If translation fails, nothing is generated |
| MOSS-Image target language | English (default) / Chinese (Simplified). MOSS-Image officially supports English and Chinese |

The translation model, Ollama URL, source language, and where it runs (GPU / CPU-resident) come from the Workflow Studio settings. Comic Creator cannot change them.

### MCP Server (AI agent integration)

Settings that let AI agents such as Claude Code use Comic Creator's features as tools. For example, ask "Make a one-page comic about a cat going to space", and the AI writes the story and script, plans the panels, draws with MOSS-Image, and checks the result. MCP (Model Context Protocol) is a standard way of connecting AI agents to outside tools. It is built into ComfyUI, so nothing extra needs to be installed.

| Item | Description |
| --- | --- |
| Enable the MCP server | When on, AI agents can connect. Off by default |
| Allow write tools | Saving and deleting assets, and sending to Eagle. When off, the AI cannot see these tools (generation is always available) |
| Endpoint URL | The address to register with the AI agent (such as `http://127.0.0.1:8188/ccc/mcp`; the port number depends on your setup) |
| Token | The password used to connect. You can "Show", "Copy", and "Regenerate" it |
| Command to register with Claude Code | The command that registers Comic Creator with Claude Code. "Copy with token" copies it with the token filled in |
| For apps that cannot register a URL (Claude Desktop etc., stdio) | An example for a settings file. It runs `tools/ccc_mcp_stdio.py`, included with Comic Creator, with Python |

To register with Claude Code:

1. Turn on "Enable the MCP server". If you are asked for a confirmation code, enter it as described in "Confirmation code" below.
2. Under "Command to register with Claude Code", press "Copy with token".
3. Paste it into a terminal (such as Command Prompt) and run it.
4. Restart Claude Code (in VS Code, reload the window) and check that the "comic-creator" tools are available.

#### Confirmation code

Changing the MCP switches, using "Show", "Copy" or "Regenerate" for the token, and "Copy with token" require a confirmation code (from v1.98.2). This keeps other devices from taking the token.

1. When you press the button, a box for the code opens, with the location of a file named `mcp_code.txt` above it.
2. Open that file, for example from File Explorer (it is in the Comic Creator folder).
3. Enter the 8-character code in it and press "Confirm".

The code is valid for 5 minutes and works only once. If it has expired, press "Write the code again" and reopen the file. After entering it once, you can keep making changes for 10 minutes (reloading the page requires a new code). AI agents that are already registered do not need the code to connect.

The main things the AI can do:

| Group | What it can do |
| --- | --- |
| Make images | Generate with MOSS-Image and Nanobanana. MOSS-Image can also use character reference (Chapter 10, 10-6), taking reference pictures from the input or output folder of ComfyUI, or by name from the asset library. Nanobanana can also use mask edit of Nano Banana 3 (Chapter 10, 10-4), so you can ask for things like "change only the rock at the lower right into a treasure chest". The AI looks at a small version of each image to check it. Images are saved to the same folders as each tab (such as `output/cc_moss`) |
| Write stories | Write stories and scripts (with the same prompts as the Auto tab; Gemini or an LLM on your own PC) |
| Lay out pages | Make a panel layout template (SVG) from a script, and work out balloon positions, sizes, and line breaks. The SVG can be loaded with "Create Template from SVG" in the Page tab (Chapter 5) |
| Draw whole pages | Go from a script to the panel layout and the pictures of several pages, and save numbered images and a zip. The text can be drawn by MOSS-Image, or added over the artwork with a font on your computer. With a font, the letters do not break, and you can later replace only the dialogue or save a PSD with artwork, borders, balloons, and text on separate layers (from v1.95.0). If you ask it to "draw panel by panel", each panel is drawn with only the characters in it. This takes longer, but characters are less likely to change their looks, and other panels are less likely to get mixed in. You can also describe the characters or give reference pictures (from v1.97.0). If the job stops partway, ask it to "draw the rest" and only the remaining pages are drawn (from v1.101.0) |
| Correct drawn pages | Redraw only one panel, or have an OCR model in Ollama read the text back and redraw wrong panels. OCR can miss malformed letters, so take a last look yourself (from v1.95.0). If a balloon covers a face, ask it to "letter the page again and avoid the faces": the AI passes the positions of the faces, and only the balloons move (only for pages whose text was added with a font; from v1.97.0) |
| Convert | Turn OCR results into a MOSS-Image layout |
| Look up and tidy | List assets and models, Nanobanana history, and the generation queue. Free up VRAM |
| Write | Save and delete assets, and send to Eagle (only when "Allow write tools" is on) |

> **Tip**
> When a job of several pages stops because of an error, a cancel, or closing ComfyUI, the finished pages are kept. Start ComfyUI again and ask the AI to "draw the rest", and it draws the remaining pages into the same folder. A request can also be given a name (`request_key` of the tool), so that an AI that repeats the same request does not draw everything twice. Both are available from v1.101.0, and jobs started with an older version cannot be continued. Finished pages started from AI Chat (Chapter 11, 11-7) cannot be continued after ComfyUI is restarted.

> **Caution**
> The token is the same as a password. Do not show it to others or paste it anywhere public. If it leaks, press "Regenerate" and the old token stops working (register again on the AI agent side too).
> Other websites opened in the browser cannot connect. If ComfyUI is opened to your LAN with `--listen`, devices on the same LAN can connect too if they have the token. If you used v1.98.1 or earlier where untrusted devices could connect, regenerate the token after updating.

> **Tip**
> The token and the MCP server settings are saved in the Comic Creator folder (`mcp_token.txt` and `mcp_config.json`). They are not browser settings, so they are not included in the backup zip.
> On Linux and macOS, from v1.75.0 these two files are saved so that only you can read them (files made by older versions are fixed the next time they are read).

### Inpaint Settings and Outpaint Settings

Specify a workflow that Workflow Studio loads automatically when you run Inpaint or Outpaint in the Image tab.

1. Check "Use default workflow".
2. Enter the name of a workflow saved in Workflow Studio in "Workflow filename".

When unchecked, the workflow currently open in Workflow Studio is used.

> **Tip**
> Workflows for I2I and T2I are not set in the Settings tab, but in "Workflow Settings" at the bottom of the Layout tab's "Generate" window and in "I2I settings" of the Image tab's Select tool (Chapter 10).

## 13-2 Backup and Restore

As explained in Chapter 1, Comic Creator stores your works inside the browser. If you clear browser data or replace your PC, your works can no longer be seen. Make backups regularly.

### Making a backup

1. Open the "Settings" tab.
2. Press "Backup" under "Backup & Restore".
3. When the save dialog opens, choose where to save (the file name is `ccc_backup_date-time.zip`). In browsers without a save dialog, it is saved to your downloads folder.
4. When the zip is finished, "Saved." is shown. With many works it can take a few tens of seconds.

> **Tip**
> Before v1.72.0, with a lot of data the backup could fail with "Failed to save: Failed to execute 'showSaveFilePicker'..." (the save dialog was opened only after the zip was made). v1.72.0 asks for the save location first.

### What is and is not included

| Included (data inside the browser) | Not included (files in folders on your PC) |
| --- | --- |
| Works, pages, groups, trash | Assets in the `assets` folder (asset panel "A") |
| Templates and template groups | Items saved with "Project" in the Image tab (asset panel "I") |
| Script tab works | Images saved in `ComfyUI/output/` (Nanobanana, Gallery, etc.) |
| Auto works and AI settings | `.env` (API keys) |
| Font tab styles, presets, and categories | G'MIC Settings |
| Integration settings (Eagle, workflows, PixiJS FX, VRAM Management, prompt translation, decision model, etc.) | ComfyUI's own settings |
| Nanobanana+, MOSS-Image, and OCR tab settings (including layouts saved in MOSS-Image, and character reference characters with their pictures) | |
| The Image tab Draw palette | |
| Your own AI Chat skills | |
| Display language, theme, tab visibility and order, export settings, etc. | |

> **Caution**
> The "not included" items cannot be protected by Comic Creator's backup. In particular, copy the `ComfyUI/custom_nodes/comfyui-comic-creator/assets/` folder (assets and Image tab projects) somewhere else.

### Restoring

1. Press "Restore" under "Backup & Restore" in the "Settings" tab.
2. Choose the backup zip file.
3. Press OK in the confirmation. When it finishes, the screen reloads automatically.

Restore merges data: items with the same name are overwritten by the zip contents, and other existing data is kept.

> **Tip**
> To erase everything and return exactly to the backup's state, clear the browser's site data before restoring.

### Moving to another PC

1. Make a backup on the old PC. Also copy the `assets` folder.
2. Install ComfyUI and Comic Creator on the new PC (Chapter 2).
3. Copy the `assets` folder into the Comic Creator folder on the new PC.
4. Open Comic Creator and use "Restore" in the "Settings" tab.

> **Caution**
> Restore in your usual browser at your usual address. If you restore while opened at a different address, the data is saved for that address (Chapter 1).

> **Chapter summary**
> - The "Settings" tab has language, theme, tab visibility and order, backup, VRAM Management, prompt translation, MCP server, Eagle, G'MIC, and Inpaint/Outpaint settings
> - Turn on "MCP Server" to ask AI agents such as Claude Code to generate images, lay out panels, and more. Treat the token like a password
> - "Backup" saves all data inside the browser (including layouts saved in MOSS-Image) to one zip. The save location is chosen first
> - Copy the `assets` folder (assets, Image tab projects) and the images in `output` separately
> - "Restore" overwrites items with the same name and keeps everything else

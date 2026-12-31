# Chapter 14 Troubleshooting

When something does not work, try these three things first. They solve most problems.

## 14-1 Three Things to Try First

| Order | What to do | Problems it often solves |
| --- | --- | --- |
| 1 | Reload the Comic Creator tab in your browser (F5) | Strange display, unresponsive buttons, outdated lists |
| 2 | Restart ComfyUI and reopen Comic Creator | Settings (such as `.env`) not applied, companion nodes not found |
| 3 | Search the "Help" tab for the feature you are having trouble with | Unclear button meanings, version differences from this book |

> **Caution**
> Before reloading, press "💾" (Save) in the Layout tab for the page you are working on.

## 14-2 Problems and Solutions

### Launching and display

| Problem | Cause | Solution |
| --- | --- | --- |
| No CC button | ComfyUI not restarted, folder in the wrong place, old ComfyUI frontend | Chapter 2, 2-7. You can also open it by adding `/ccc` to the address |
| Works you made before are missing | Opened in a different browser or at a different address (`127.0.0.1` vs `localhost`, port number) | Open it in your usual browser at your usual address (Chapter 1) |
| Shown in Japanese though you want English | You chose Japanese before, or your browser language is Japanese or one that is not supported (the first time, it follows the browser language) | Choose English in "設定" (Settings) > "言語" (Language) |
| Some text stays in Japanese / some names stay in English | Some parts of the app, such as tool and button names in the Image tab, are not translated | This is how v1.59.0 works. This book follows the screen |
| Some tabs at the top are missing | They are hidden in the Settings tab | Check them in "Settings" > "Tabs: show, hide and order" (Chapter 13, 13-1) |

### Works and pages

| Problem | Cause | Solution |
| --- | --- | --- |
| The templates are gone | You deleted them (the "A4縦_3コマ" and "A4横_3コマ" that are there at first do not come back automatically once deleted) | Make one with "Page" tab > "Templates" > "Create Template" (Chapter 4) |
| A page you made is not in the works list | You made it without opening a work | Look in "Works" > "Groups" > stock, and use "Move" to put it in a work |
| Page size does not match the work | The page was made with "Quick" | Use "Insert as Page" in the asset panel's "T" tab (Chapter 4, 4-3) |
| You deleted a page | — | "Works" > "Groups" > "Trash", then "Restore" (Chapter 5) |

### Images, balloons, and text

| Problem | Cause | Solution |
| --- | --- | --- |
| An image went into the wrong panel | It was dropped outside a panel | Drop it on the panel you want. Afterwards, "Move" in the layer panel can move it |
| You can no longer grab an image | It went outside the panel | Select it in the layer panel and press "⊕" (OC) (Chapter 6) |
| An image or balloon cannot be selected or moved | It is locked (🔒) | Unlock it (🔓) in the layer panel |
| Balloons cannot be moved | "Edit: OFF" | Set "Edit: ON" in "Balloon" |
| Dialogue overflows a balloon, or "⚠ Text sticks out of ..." appears | The balloon is too small, or it is partly outside the panel | Click the dialogue in the warning to select the balloon, then use smaller letters, enlarge the balloon, or move it into the panel (Chapter 7) |
| An image added later hides balloons and dialogue | In v1.96.1 and earlier, new images were placed in front of everything | Move the image back with "↓" in the layer panel. From v1.97.0, new images go below the balloons |
| Clicking a panel does not place text | Text mode is off | Turn on the "T" button in "Text" |
| Text is not confirmed in the Image tab | Enter starts a new line there | Press Ctrl+Enter (⌘+Enter on Mac) to confirm (Chapter 9) |
| The Image tab says "You cannot paint on a vector layer" | You used the brush or bucket fill with a vector layer selected | Add a new layer, or press "Rasterize" in the Vector tool (Chapter 9, 9-8) |
| Image to SVG says "the picture is incomplete" | The conversion reached the "Detail limit" | Change the "Image type" to "Illustration" or "Photo", or raise the "Detail limit" (Chapter 9, 9-8) |
| The original image disappeared after processing | Processing in the "Image" sub-tab hides the original image | Show the original again with the 👁 button in the layer panel (Chapter 6) |
| Background removal fails | No internet connection, or the BiRefNet model or Mask Editor One is not set up correctly | Choose "Light (@imgly)". The first use needs internet. If "BiRefNet" is grayed out, check Mask Editor One and the model. If only BiRefNet-v2 models fail, update ComfyUI to a version that supports BiRefNet-v2 |
| The "BiRefNet model" selector does not appear | Mask Editor One is v0.1.13 or earlier | Update Mask Editor One to v0.1.14 or later (background removal still works with the default model without updating) |
| System fonts do not appear | A browser other than Chrome/Edge, or access not allowed | Press "Load system fonts" in Chrome or Edge and allow access (Chapter 8) |

### Exporting

| Problem | Cause | Solution |
| --- | --- | --- |
| Only some pages are exported | You changed the range in "Pages:" | Check the range and set it to "1 to the last page" (Chapter 4, 4-7) |
| Pages from another work were exported | You cleared the filter above the list | Select the work in "Works" and open it with the "Export" button |
| The font changed in the export | A web font was not loaded yet (e.g., offline) | Connect to the internet, display the page once, then export |
| The draft is not exported | The draft layer is never exported | Put things you want exported in a panel or the overlay |
| PSD export fails | The `psd-tools` package is not installed | Install it with the command in Chapter 2, 2-3, and restart ComfyUI |
| PSD export shows "Request Entity Too Large" | v1.96.1 and earlier could not export large pages as PSD | Update to v1.97.0 or later and restart ComfyUI |
| "Open PSD" says "The PSD file is too large" | The file is over the limit (250 MB; 50 MB in v1.97.1 and earlier) | Update to v1.97.2 or later. If it still appears, export at a smaller size, or open a PNG instead |

### AI and integrations

| Problem | Cause | Solution |
| --- | --- | --- |
| Nanobanana says the API key is not set | No `.env`, wrong format, or ComfyUI not restarted | Chapter 10, 10-3. `.env` goes directly in the Comic Creator folder |
| Nanobanana's second and later images cannot be inserted | You have not chosen them from the thumbnails (the first image is selected at first) | Click a thumbnail below the result to choose it, then press "Insert into Panel". The images are also kept in `ComfyUI/output/cc_nanobanana/` |
| Nanobanana (native) says "COMFY_API_KEY not set" | No `COMFY_API_KEY` in `.env`, or ComfyUI not restarted | Write `COMFY_API_KEY=your key` in `.env` and restart. If you do not use it, set "Engine" in the Settings tab back to Gemini API (Chapter 10) |
| Nano Banana Pro or Nano Banana 3 is unavailable with the native node, or 2K/4K cannot be chosen for Lite | Limits of the native node route (Pro and Nano Banana 3 unsupported; Lite is 1K only) | Set "Engine" in the Settings tab to Gemini API |
| 8K, "Thinking level:" or "Feature:" does not appear (or is grayed out) | The model is not gemini-nano-banana-3, or the engine is the native node | Set the engine to Gemini API and choose gemini-nano-banana-3 as the model (Chapter 10, 10-4) |
| "Add the image to upscale to the I2I input." appears | "Feature:" is Upscale, but there is no image in the I2I input | Add the image you want to enlarge to "Image-to-Image" on the right |
| A message telling you to use "Paint mask" appears | "Feature:" is Mask edit, but nothing is painted on the first image | Press "Paint mask", paint the area and press "Done" (Chapter 10, 10-4) |
| With Mask edit, the whole image changes or the painted area is ignored | ComfyUI was not restarted after updating Comic Creator | Restart ComfyUI and reload the browser |
| MOSS-Image says "ComfyUI is too old (please update)" | ComfyUI is too old to support MOSS-Image | Update ComfyUI and restart |
| MOSS-Image says "model not found" | The diffusion model, text encoder, or VAE is not in the expected folder | Place them as in the table in 10-6 (Chapter 10), then press "Reload model lists" |
| Nothing is drawn where an empty Text box was | Boxes with no text are not sent | Type text into the box |
| The character reference section of MOSS-Image says "needs SnapRef Moss (ComfyUI-SnapRef-Moss) installed" or "weight file was not found" | The SnapRef Moss node or weights are missing, or ComfyUI was not restarted | Put the node in `custom_nodes` and the weights in `models/snapref_moss/`, restart ComfyUI and press "↻" (Chapter 10, 10-6) |
| Character reference adds color to a black-and-white page | The reference pictures are in color, or the prompt contains color words | Turn on "Draw in black and white". Remove color words from the prompt and the layout captions (Chapter 10, 10-6) |
| Character reference drops small items such as ribbons, or a second person does not follow the reference | Only a face picture is used. With PRE1 weights only one character per generation follows a reference | Add a full-body picture, or turn on "Also add this character's appearance description". For other people use "Characters referenced together" with v4 weights, "Characters added by description only", or choose a character per panel in Per panel mode |
| Choosing MOSS-Image in Auto says "No MOSS-Image model is selected" | No model is chosen on the MOSS-Image tab | Open the MOSS-Image tab and choose the models (Chapter 11, 11-6) |
| MOSS-Image draws text or frames in the picture | The prompt contains words such as "cover" or "magazine", or there are text boxes | Check "Generate with text disabled", or remove those words from the prompt (Chapter 10, 10-6) |
| Nanobanana+ in "Local" says no local workflow is registered | No workflow has been registered | Register a Workflow Studio workflow with "⚙" (Chapter 10, 10-7) |
| Nanobanana+ in "Local" uses only some of the images | The workflow has too few image inputs (fixed except for Qwen Image 2.1) | Keep the image count within the "(count/limit)" shown |
| The OCR tab says "cannot reach Ollama" or "no OCR model found" | Ollama is not running, or the model is not installed | Start Ollama, install the model with `ollama pull`, and press "Reload models" (Chapter 10, 10-8) |
| OCR cannot read vertical text, or returns nothing or the same word repeatedly | A weak spot of the OCR model | Use "Whole-image read (Chat TE)" or "Re-read text boxes from crops with another model" (Chapter 10, 10-8). On repetition it retries in grayscale automatically |
| An OCR table is marked "Not cross-checked" | There is no table model, so only one model read it | Install it with `ollama pull hf.co/PaddlePaddle/PaddleOCR-VL-1.6-GGUF`, press "Reload models", choose it in "Table model", and read again (Chapter 10, 10-8) |
| OCR does not find a table, or the table is cut off | Tables are missed in some images, and large tables cannot be read in one go | Set "Draw type" to "Table", draw a box, and press "Re-read selected". Split a large table into several boxes (Chapter 10, 10-8) |
| The OCR "Whole-image read" fails | Chat TE is not installed in ComfyUI, or VRAM is short | Install Chat TE and restart ComfyUI; turn on "VRAM Management (Ollama)" |
| After using the whole-image read (Chat TE) or MOSS-Image, every generation fails or "cannot connect to ComfyUI" appears | The read model and an image-generation model were in GPU memory together and ComfyUI stopped with an error (likely in v1.68.1 and earlier) | Restart ComfyUI. From v1.69.0 the models are swapped automatically (Chapter 10, 10-8). In older versions, press "Unload Models" in ComfyUI before switching |
| In MOSS-Image or OCR, a new box appears when you meant to move one | You dragged while in "Draw" | Switch to "Select" before moving. Delete the extra box with the Delete key, and press Ctrl + Z if you deleted too much (Chapter 10) |
| The "workflow studio" tab says "was not found" | ComfyUI-Workflow-Studio is not installed | Install it and restart ComfyUI (or ignore it if you do not use it) |
| After Generate, the original image is still there | Generated images are layered on top | Delete unneeded originals in the layer panel |
| Auto shows "Failed to fetch" | The local LLM URL and the address you opened do not match | Match the host name (`http://127.0.0.1:11434` if you opened `127.0.0.1`) |
| The decision model shows "not set" | Opened at a different address from Workflow Studio | Open at the same address as Workflow Studio, including the port number |
| 3D Pose / 3D Text shows an error | comfyui-vrm-pose-editor is not installed, or the folder name differs | Install it with the folder name `comfyui-vrm-pose-editor` (Chapter 2) |
| PixiJS FX shows an error when opened | comfyUI-particle-pixijs is not installed | Install it and restart ComfyUI |
| GPU memory runs out during image generation | Ollama models are using VRAM | "Settings" > "VRAM Management (Ollama)" (Chapter 13) |
| "Prompt translation failed, so nothing was generated" appears | The Workflow Studio translation model is missing, Ollama is not running, or the text is too long | Check the translation model and the Ollama connection in the Workflow Studio settings. In a hurry, turn off "Translate automatically when generating" in "Settings" > "Prompt Translation" and write in English (Chapter 10, 10-5) |
| The 🌐 button does not appear | Workflow Studio is missing or v0.9.9 or earlier; "Use prompt translation" is off. It never appears for Nanobanana (Gemini) or for Auto with the Gemini engine | Check the status in "Settings" > "Prompt Translation" (Chapter 13) |
| Backup shows "Failed to save: Failed to execute 'showSaveFilePicker'..." | v1.71 or earlier, and making the zip took long because of a lot of data | Update to v1.72.0 or later (Chapter 13) |
| Boxes I drew disappeared after sending from OCR to MOSS-Image | "Send to MOSS-Image tab" clears the layout before adding (since v1.71.0) | Save the layout in the MOSS-Image tab before sending (Chapter 10, 10-6) |
| "Create layout with AI" shows "The AI response could not be read as a layout" | The model could not answer in the required form (JSON) | Press it again. If that does not help, choose another model (such as gemini-3.5-flash) |
| "Create layout with AI" does not follow the request | The model is not capable enough (such as a small local model) | Use Gemini. For a local model, use 9B or larger with "Thinking mode". Write a more specific request |
| "Gemini did not respond within 600 seconds" appears | The Gemini 4 thinking level is high and the answer took too long | Lower the "Thinking level" or choose another model (Chapter 11, 11-4) |
| The AI Chat only replies and does no work | "Use CC tools" is off, or the model does not support tool calling or is too small | Turn it on and be specific, such as "in panel 2". If that does not help, choose a larger model (Chapter 11, 11-7) |
| "Draw finished pages" fills the artwork with balloons of broken text | In v1.96.0, scene descriptions could reach MOSS-Image in Japanese or another language | Update to v1.96.1 or later, restart ComfyUI, and draw the page again |
| "Draw finished pages" adds letters or sound effects you did not ask for | The AI that draws the artwork sometimes adds them | Ask to redraw the panel, such as "Redraw panel 3 of m1" (Chapter 11, 11-7) |
| Auto says "This is not valid JSON" | The JSON is broken (missing brackets or commas, extra sentences around it, and so on) | Fix it according to the reason shown. Use the output of "Copy JSON" as a model (Chapter 11, 11-5) |
| Auto says "No script panels found" | The JSON does not have the form `pages` → `panels` | Match the example in Chapter 11, 11-5 |
| "Generate images" stops partway | Three panels failed in a row | Check the reason shown, fix it, and continue with "Missing panels only" (Chapter 11, 11-6) |
| In pages drawn by an AI agent, a character changes its looks, or other panels get mixed in | The page is drawn all at once as one picture | Ask it to "draw panel by panel" and describe the characters (Chapter 13; from v1.97.0) |
| An AI agent (such as Claude Code) cannot connect to Comic Creator | The MCP server is off, ComfyUI is not running, or the port number in the URL is wrong | Turn on "Enable the MCP server" in the Settings tab and register the address shown in "Endpoint URL" (Chapter 13) |
| The AI agent gets a connection error (401, authentication required, etc.) | The token is wrong (it was regenerated, or the copy was incomplete) | Register again with "Copy with token" (Chapter 13) |
| A confirmation code is requested in the MCP settings | This protects the token (from v1.98.2) | Open `mcp_code.txt` at the location shown on the screen and enter the code in it (Chapter 13) |
| "The code is wrong or has expired (5 minutes)" appears | An old code was entered, or 5 minutes have passed | Press "Write the code again", reopen `mcp_code.txt`, and enter the code (Chapter 13) |
| The AI agent cannot save or delete assets | "Allow write tools" is off | Turn it on (Chapter 13) |
| G'MIC does not open, or its setting cannot be saved | The location or name of the executable is wrong, or it is inside ComfyUI's `input`, `output`, or similar folders | Check the red warning in "Settings" > "G'MIC Settings" and specify the location of `gmic_qt.exe` again (Chapter 12, 12-4) |

> **Chapter summary**
> - When stuck, try reloading, restarting ComfyUI, and searching the Help tab, in that order
> - If works are missing, check the browser and address
> - Always check the "Pages:" range when exporting
> - For integration errors, check that the required custom node is installed and that ComfyUI was restarted

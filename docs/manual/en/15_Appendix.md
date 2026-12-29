# Appendix

## A Glossary

| Term | Meaning | Chapter |
| --- | --- | --- |
| Work | A set of pages with a width and height | Chapters 1, 5 |
| Page | One sheet within a work | Chapter 1 |
| Template | A panel-layout pattern for a page | Chapters 4, 5 |
| Panel | A frame on the page. Its contents are clipped to its shape | Chapter 1 |
| Sub-panel | A small panel created inside a panel | Chapter 6 |
| Overlay | The front layer covering the whole page | Chapter 6 |
| Draft layer | The front-most sketch layer. Never exported | Chapter 6 |
| stock | A built-in group holding pages that are not in a work | Chapter 5 |
| Asset | Material that can be inserted from the asset panel | Chapter 6 |
| Balloon | A speech bubble for dialogue | Chapter 7 |
| Extension balloon | A follow-on balloon joined by a narrow neck | Chapter 7 |
| Outline (bag text) | Text with a thick border around the outside | Chapters 7, 8 |
| Style | Settings for text appearance (fill, stroke, outline, shadow, etc.) | Chapter 8 |
| Preset | A combination of font + size + style | Chapter 8 |
| Mask | A layer for hiding or showing parts of an image | Chapters 7, 9 |
| Halftone | Dot patterns like screentone | Chapter 7 |
| Layer | A level on which images and text are stacked | Chapters 6, 9 |
| Adjustment layer | A layer that adjusts the brightness or color of the images below without altering them (Image tab) | Chapter 9 |
| T2I | Making an image from text (Text to Image) | Chapter 10 |
| I2I | Regenerating an image from an image (Image to Image) | Chapter 10 |
| Inpaint | Redrawing only part of an image with AI | Chapter 10 |
| Outpaint | Extending an image beyond its edges with AI | Chapter 10 |
| Denoise | In I2I, how much to change from the original | Chapter 10 |
| API key | Your personal key for using services such as Gemini | Chapter 10 |
| Local LLM | A text-generating AI running on your own PC (Ollama, etc.) | Chapter 11 |
| Decision model | An AI that answers questions with probabilities instead of writing text | Chapters 11 and 10 |
| Thinking level | How much Gemini 4 thinks before answering (LOW to XHIGH). Lower is faster and cheaper. Nano Banana 3 image generation also has it (MINIMAL to HIGH) | Chapters 11 and 10 |
| Layer split | In Nano Banana 3, separating one picture into transparent PNGs of the background, characters, objects and so on | Chapter 10 |
| Mask edit | In Nano Banana 3, redrawing only the painted area of an image | Chapter 10 |
| SVG | An image format that keeps lines and text as shapes (vector). It does not get rough when enlarged | Chapters 9, 10 |
| PSD | The image format of Photoshop. It can keep artwork, balloons, and text on separate layers | Chapters 5, 9, 11 |
| Vector layer | A layer kept as SVG (Image tab). You can change the color and shape of each part | Chapter 9 |
| Node (point) | A point that defines the shape of a vector or outline. Not the same as a ComfyUI "node" | Chapter 9 |
| BiRefNet-v2 | A newer version of the AI model for background removal. It keeps hair and thin lines well. Used through Mask Editor One | Chapters 6 and 9 |
| OCR | Reading the text in an image. In the OCR tab, it also finds each text's position (box) | Chapter 10 |
| Table model | The model that reads the rows, columns, and merged cells of a table in the OCR tab (the regular PaddleOCR-VL). Used together with the "OCR model" that reads the text | Chapter 10 |
| bbox (box) | A rectangle within an image. Used in the MOSS-Image layout and in OCR results | Chapter 10 |
| Chat TE | A ComfyUI custom node that lets you chat with a text encoder (such as Qwen3-VL). Used for OCR's whole-image read | Chapter 10 |
| VRAM | GPU memory | Chapter 13 |
| Prompt translation | Translating prompts in your own language into English (for MOSS-Image, Chinese is also possible) before sending, with the Workflow Studio translation model (such as PLaMo 3 Translate) | Chapters 10 and 13 |
| WeVisOne-VL | An AI that finds things in an image and makes boxes or cut-outs. Usable for OCR layout detection and Image tab cut-outs (trial) | Chapters 9 and 10 |
| MCP | Model Context Protocol, a standard way of connecting AI agents to outside tools. Comic Creator has a built-in MCP server | Chapter 13 |
| Token | The password for connecting to the MCP server. Treat it like a password | Chapter 13 |
| Character reference | Drawing the same character in any number of panels from its reference pictures. MOSS-Image uses SnapRef Moss (a third-party adapter) for it | Chapters 10 and 11 |
| Kinsoku | Japanese line-breaking rules: adjusting line breaks so that marks such as 、 and 。 do not start a line and opening brackets do not end one | Chapter 7 |
| dpi | Dots per inch. How fine a print is | Chapter 5 |

## B Keyboard and Mouse Operations

### Layout tab

| Operation | Effect |
| --- | --- |
| Delete / Backspace | Delete the selected image, balloon, etc. |
| Alt + drag a handle | Resize an image without keeping its aspect ratio |
| Shift + drag a blue handle | Slant text |
| Alt + click 👁 in the layer panel | Show / hide all items of the same kind |
| Double-click (text, balloon) | Retype the text in the "Properties" tab at the far right |
| Double-click (image) | Open in the Image tab |
| Esc (Polygon, Vector Curve) | Remove the last point |
| Enter (Vector Curve) | Finish without closing |
| Ctrl+Z (⌘+Z on Mac) | Undo the last operation (same as "↶" in the control bar; from v1.97.0) |

Pressing Ctrl+Z inside a text input box undoes the typing in that box, not the page.

### MOSS-Image tab (layout editor)

| Operation | Effect |
| --- | --- |
| Shift + drag | Always draw a new box |
| Shift + click (without dragging) | Add a box to (or remove it from) the selection; selected boxes move together |
| Delete | Delete the selected box |
| Ctrl + Z | Bring back deleted boxes |
| Esc / Ctrl + Enter | Finish typing in a text box |
| Press a text box twice quickly | Edit its text again |
| Ctrl + wheel | Zoom in or out around the cursor |
| Middle-button drag | Move the visible area |
| + / - / 0 | Zoom in / zoom out / fit |

### OCR tab

| Operation | Effect |
| --- | --- |
| Shift + click | Add a box to (or remove it from) the selection |
| Delete | Delete the selected boxes |
| Ctrl + Z | Bring back deleted boxes |
| Ctrl + V | Paste and open an image |
| Ctrl + wheel | Zoom in or out around the cursor |
| Middle-button drag | Move the visible area |
| + / - / 0 | Zoom in / zoom out / fit |

### Page tab

| Operation | Effect |
| --- | --- |
| Ctrl (⌘ on Mac) + click | Select multiple pages |
| Double-click a work card | Open the work |

### Image tab

| Key | Effect |
| --- | --- |
| V / B / T / S / P / G | Switch to Select / Draw / Text / Shape / Vector / Fill |
| Space + drag | Pan the view |
| Ctrl+Z / Ctrl+Y | Undo / Redo |
| Delete / Backspace | Delete the selected layer (Select tool) |
| Enter / Ctrl+Enter | New line / confirm in the text input box |
| Esc | Cancel the eyedropper |
| D / E | Switch to Draw / Erase (Draw tool) |
| X | Swap Color 1 and Color 2 (Draw tool) |
| [ / ] | Make the brush smaller / larger (Draw tool) |
| Ctrl + G / Ctrl + Shift + G | Group / ungroup parts (Vector tool) |
| Ctrl + D | Duplicate parts (Vector tool) |
| Arrow keys | Move parts or nodes by 1px (10px with Shift; Vector tool) |
| C | Switch the selected nodes between corner and smooth (Vector tool) |
| Shift + click | Select several parts or nodes (Vector tool) |

### 3D Pose and 3D Text

| Operation | Effect |
| --- | --- |
| Left drag / right drag / wheel | Rotate / pan / zoom the camera |
| Drag a blue sphere | Rotate a joint (Alt + up-down for the Z axis) |

## C Reference Links

| Name | Location |
| --- | --- |
| ComfyUI Comic Creator (GitHub) | https://github.com/ketle-man/comfyui-comic-creator |
| In-app help | The "Help" tab in Comic Creator |
| Sample SVG templates | The `sample_svg` folder on GitHub |

For companion custom nodes and software (ComfyUI-Workflow-Studio, comfyui-vrm-pose-editor, comfyUI-particle-pixijs, Eagle, G'MIC, Ollama, etc.), check their distribution pages for the latest information.

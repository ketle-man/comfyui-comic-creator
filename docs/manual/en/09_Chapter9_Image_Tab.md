# Chapter 9 Image Tab: Layered Image Editor

The "Image" tab is an image editor that works with stacked layers. You work on a single canvas, separate from the pages of the Layout tab.

- Put a title or dialogue on a single image
- Crop an image, add margins, remove the background
- Stack layers to paint and process
- Send the edited image back to a panel in the Layout tab
- Extract the outline of a picture, or edit an SVG (a picture made of shapes that stays sharp when enlarged)

## 9-1 The Screen

| No. | Area | Role |
| --- | --- | --- |
| ① | Toolbar (left) | Tool buttons. Hover over an icon to see its name |
| ② | Action bar (top) | Open, new, close, undo, save, send |
| ③ | Options bar (below ②) | Settings for the selected tool |
| ④ | Canvas (center) | The image being edited |
| ⑤ | Right panel | Properties of the selection and the list of layers |

Press "Fit" below the canvas to fit it to the screen, or "100%" for actual size. Hold Space and drag to pan the view.

The asset panel (A, F, I) also appears on the left. Assets in "A" can be added as a new layer with "Insert as Layer". To make the work area wider, collapse the asset panel with the button at its top right (a square with a bar on the left; press it again to open the panel).

## 9-2 Adding Text to a Single Image

First, let's go through the most common task: adding text to an image and saving it.

1. Open the "Image" tab.
2. Drag and drop the image file onto the canvas (or choose it with "File Open").
3. Press "T" (Text) in the toolbar.
4. In the options bar, choose Color, Size, and Font. Check "Vertical" for vertical text.
5. Click where you want the text. An input box opens; type the text and press "OK".

6. To reposition the text, press the arrow (Select) and drag the text.
7. To add an outline or shadow, select the text and press "Style" in the options bar (the same window as in Chapter 7, 7-2).
8. Press "PNG" in the action bar to save.

> **Caution**
> In the text input box, **Enter starts a new line** and **Ctrl+Enter (⌘+Enter on Mac) confirms**. Esc cancels.

> **Tip**
> "Insert" in the text tool's option bar opens the "Insert text" screen, where you can insert a Script tab cell or text read in the OCR tab (10-8). OCR text goes in as text layers at the positions of the detected boxes (two or more are grouped into an "OCR" group).

> **Tip**
> Double-click text you placed to retype it. Styles saved in the Font tab can be applied by clicking them in the asset panel's "F" tab.

## 9-3 Opening and Creating Images

| Button | What it does |
| --- | --- |
| File Open | Open an image from your PC. Dragging and dropping onto the canvas also works. If an image is already open, the new one is added as a new layer (sized to fit the canvas) |
| Open PSD | Open a PSD (Photoshop) file with its layers (up to 250 MB; 50 MB in v1.97.1 and earlier) |
| New | Enter the size as `WxH` (for example, `1024x1024`) to create a blank canvas (max 8192) |
| Draft | Create a light canvas with the same aspect ratio as the current work (for rough sketches; requires an open work) |
| Close | Close the current image. You are asked whether to save |
| ↩ ↪ | Undo (Ctrl+Z) / Redo (Ctrl+Y) |

> **Tip**
> In the Layout tab, double-click an image in a panel or press "🖌" (Edit in Image tab) in the control bar to open it in the Image tab. When you finish editing, press "Layout" to write it back to the original image (9-6).

> **Caution**
> "Open PSD" and saving as PSD require the `psd-tools` package (Chapter 2, 2-3).

## 9-4 Tools

| Button | Tool | Key | What it does |
| --- | --- | --- | --- |
| Arrow | Select | V | Select, move, resize, and rotate layers. Crop and add margins |
| ✏ | Draw | B | Paint with a brush |
| T | Text | T | Add text |
| "3D" with a shadow | 3D Text | — | 3D lettering (requires comfyui-vrm-pose-editor; Chapter 12) |
| Overlapping circle, triangle and square | Shape | S | Draw shapes |
| Points and a line with a "v" | Vector | P | Edit an SVG part by part (9-8) |
| 🪣 | Fill | G | Bucket fill (solid or gradient) |
| 🎭 | Mask | — | Create masks |
| ≈ | Blur | — | Blur / mosaic |
| fx | Filter | — | G'MIC filters (Chapter 12) |
| A person in a dotted frame | BG Remove | — | Remove the background |
| ⤢ | Upscale | — | Enlarge, denoise, sharpen |

### Select: cropping and adding margins

Besides moving layers, the Select tool can change the canvas size.

| Button | Description |
| --- | --- |
| ✂ Crop | Crop the canvas. Drag the dotted frame, or enter X, Y, width, and height in the right panel, then press "Apply" |
| ⛶ Extend Canvas | Add margins to the top, right, bottom, and left of the canvas. Check "Link all sides" to use one value. Choose the "Margin color": extend edge pixels, transparent, white, or black |

Press Delete to delete the selected layer (nothing is deleted when only one layer remains).

### Draw: painting with a brush

Set the brush color, size, and opacity, then drag to paint. Press the eyedropper next to the color picker and click the canvas to pick that color. Pen pressure is supported.

When the Draw tool is selected, a color palette appears in the row below the tools.

- **Color 1 / Color 2**: the color you paint with (Color 1) and a spare color (Color 2). They start as black and white.
- **Basic**: 20 common colors. Click one to use it.
- **Custom**: 20 slots for your own colors. Click an empty slot to register the current color.

Right-click a color for "Register current color", "Edit color...", "Delete" (custom colors), and "Restore default color" (a basic color you changed). Registered colors are saved in the browser, not in the work data.

While using the Draw tool, these keys work (not while typing in a text field):

- **D / E**: switch to Draw / Erase.
- **X**: swap Color 1 and Color 2.
- **[ / ]**: make the brush smaller / larger.
- **B**: open or close the brush picker (from other tools, B switches to Draw).

### Shape: drawing shapes

Draw rectangles, ellipses, lines, chains, ropes, My Curve, and more. When "Same Layer" at the left of the options bar is on (default), shapes are drawn on the same layer instead of adding a new layer each time. Rectangles and ellipses can be filled with a solid color, gradient, or texture.

### Fill: bucket fill

Fills the clicked spot and the connected area of similar color. Raise "Tolerance" to include slightly different colors. Choose "Gradient" to fill with a gradient.

### Mask

Create mask layers to hide parts of an image or to mark areas for AI to redraw. Besides Paint (brush), there are sub-tools that define areas by color, transparency, text, or shapes. With "Vector" you can enclose a shape with a pen, or extract the outline of a picture automatically (9-7).

When Workflow Studio is installed, the Mask tool shows "Inpaint" (redraw an area with AI) and "Outpaint" (extend the image outward with AI) (Chapter 10).

"Nanobanana+" next to them sends the picture and the mask to the Nanobanana+ tab, where Nano Banana 3 redraws only the painted area (Chapter 10, 10-4). This one works without Workflow Studio.

When the "Mask Editor One" custom node (SAM3) or "ComfyUI-WeVisOne-VL" (which also needs the `wevisone_vl_4b_*.safetensors` weights) is installed, the "SAM3" sub-tool is available: name what to cut out in English (for example, cat or person) to make a mask. Since v1.71.0, the drop-down at the left of that bar chooses the cut-out engine, "SAM3" or "WeVisOne" (when only one is installed, that one is selected).

- **SAM3**: cuts out an object with sharp edges. "Max" sets the number of candidates.
- **WeVisOne**: a soft cut-out that keeps edges such as hair semi-transparent; good for people in photos. A short English phrase (for example, the girl in a red coat) works best. A trial feature.

### Blur, BG Remove, Upscale

| Tool | Description |
| --- | --- |
| Blur | Blur or mosaic the whole image or a rectangular area |
| BG Remove | Remove the background. In Model, choose "Lightweight (@imgly)" or "BiRefNet (Mask Editor One)". For the light model, choose the quality in Quality (42MB / 84MB / 168MB). The first use needs an internet connection to download the model. With BiRefNet, choose the model to use in "BiRefNet model" |
| Upscale | Enlarge the image. Denoise and sharpen are also available |

> **Caution**
> The "BiRefNet" model in BG Remove can be chosen only when the custom node "Mask Editor One" and the BiRefNet model are installed. If they are not, it is grayed out, so use the light model. With Mask Editor One v0.1.14 or later, "BiRefNet model" also lists BiRefNet-v2 models marked `[v2]` (see the tip in Chapter 6, 6-6 for the types and where to get them).

## 9-5 The Layer Panel

| Button | What it does |
| --- | --- |
| + | Add a new layer |
| M | Add a mask layer |
| − | Delete the selected layer |
| ↑ ↓ | Change the stacking order |
| 📁 Group | Select two or more layers with Shift+click and press to put them in a folder-like group |
| Flatten | With two or more layers selected, merge them into one. With one or none selected, flatten all layers into one |

On each layer row you can toggle visibility and lock, and change opacity. The duplicate button below the opacity slider duplicates the selected layer.

From the bottom of the panel you can add 12 kinds of **adjustment layers**, such as brightness, contrast, and saturation. An adjustment layer changes the colors of the layers below it without altering the original images.

## 9-6 Saving and Sending

Save and send buttons are on the right side of the action bar.

### Save

| Button | What is saved | Where |
| --- | --- | --- |
| PNG | One image combining all layers | Downloaded to your PC |
| PSD | A PSD file with layers kept (adjustment layers are baked into the layer below) | Downloaded to your PC |
| Project | The editing state including the layer structure, so you can continue later | The asset panel's "I" tab |
| Gallery | One image combining all layers | ComfyUI's `output/cc` folder |

> **Tip**
> Save images you may revise later with "Project". Choose one in the asset panel's "I" tab and press "Open" to restore it with all its layers. A PNG cannot have its text retyped.

### Send

| Button | Destination |
| --- | --- |
| Layout | The Layout tab. An image opened with "Edit in Image tab" is written back to the original; otherwise it is inserted as a new image into the selected panel |
| Eagle | The image manager Eagle (Chapter 12) |
| wsI2I | The I2I (image-to-image) input of Workflow Studio (Chapter 10) |
| LI Node | The Load Image node selected in ComfyUI's screen (only when opened from the CC button) |

> **Tip**
> A canvas made with "Draft" and sent with "Layout" goes into the page-wide draft layer, not a panel.

## 9-7 Tracing Outlines: Turning a Shape into Lines

"Vector" in the Mask tool can extract the outline of a picture as lines automatically. After adjusting the points (nodes), you can use the lines for a mask, a cut-out, a vector layer, or an exported file.

1. Open an image, press "🎭" (Mask) in the toolbar, then press "Vector" in the options bar.
2. In the right panel, choose "Trace" under "Method".
3. Choose the "Target image" (all visible layers, or one layer) and the "Source".
4. Press "Extract Outline". The outline and its points appear over the picture.
5. If the shape is not right, move the sliders under "Extraction". The outline is extracted again as you move them.

| Source | Good for |
| --- | --- |
| Image (auto background) | Pictures with a nearly plain background. Try this first |
| Image (pick background) | Choosing the background color yourself. Press "Pick color" and click the background |
| Image (dark areas) | Line art on white paper and the like |
| Mask layer | Pictures with a busy background. Turns the shape of a mask made with SAM3 and so on into lines |

### Adjusting the lines

| Action | Result |
| --- | --- |
| Click a line | Select that line (path) |
| Drag a point | Change the shape. The handles coming out of a point change the curve (hold Alt to move one side only) |
| Double-click a line | Add a point |
| Delete / Shift + Delete | Delete the point / delete the whole line |

> **Caution**
> Changing "Extraction" extracts the outline again, so any points you moved by hand are lost. Match the shape with the sliders first, then adjust the points.

### Using the outline

| Button | What it does |
| --- | --- |
| Fill to Mask | Fills the inside of the outline into the mask layer (the Enter key also works). If no mask layer is selected, a new one is made |
| Cut Out to New Layer | Makes a new layer cut out along the outline. "Feather" softens the edge |
| Make vector layer | Makes a vector layer whose colors and shapes you can change later (9-8) |
| Save (under "Export") | Saves the outline, cut-out, or black-and-white mask as SVG, or the cut-out or mask as PNG |

## 9-8 Vector Layers: Editing SVG

A vector layer keeps a picture as shapes (SVG) instead of a grid of dots. It is redrawn whenever you resize it, so its edges do not become rough. It suits crisp pictures such as logos, decorative lettering, and marks.

Edit it with Vector (points and a line with a "v", the P key) in the toolbar. On the right are the settings ("VECTOR") and the list of parts ("Parts").

### Three ways to make one

| Way | Steps |
| --- | --- |
| Open an SVG file | Press "Open SVG". File Open and drag and drop also work |
| From an outline | Press "Make vector layer" in Trace (9-7) |
| Convert an image with AI | Press "Convert to SVG" under "Image to SVG" (see below) |

### Editing parts

An SVG is made of a number of "parts".

| Action | Result |
| --- | --- |
| Click | Select a part (Shift + click for several; you can also select in the "Parts" list) |
| Drag | Move |
| Drag a corner | Resize |
| Drag the circle at the top | Rotate (hold Shift for 15° steps) |
| Double-click | Enter a group. Esc goes back |
| Ctrl + G / Ctrl + Shift + G | Group / ungroup |
| Ctrl + D / Delete | Duplicate / delete |

Change colors with "Fill", "Stroke", "Stroke width", and "Opacity" under "Fill & stroke".

### Moving points (nodes) to change a shape

Select one shape and press "Nodes" to change its shape by moving its points.

- Double-click a line to add a point. Delete removes it.
- Drag a box from an empty spot, or Shift + click, to select several points. You can move or delete them together.
- The C key (or "Corner ⇄ smooth") switches between a sharp corner and a smooth curve.

### Converting an image to SVG (Unlimited-SVG)

With the AI model Unlimited-SVG, you can convert an ordinary image to SVG. It needs an Unlimited-SVG custom node pack in ComfyUI and the model weights. The weights are not downloaded automatically, so place them as the node pack describes. If your GPU has 12 GB of memory or less, "Unlimited-SVG T8", which can use smaller weights, is a good choice.

1. Under "Image to SVG", choose the layer to convert in "Source".
2. Choose the "Image type" (Logo / icon, Line art / diagram, Illustration, Photo).
3. Press "Convert to SVG". One picture takes tens of seconds. "Cancel" stops it.

> **Caution**
> This does not trace the original; the AI redraws it. Fine details such as eyes and hands may change. To keep the exact shape, use Trace (9-7).

> **Tip**
> If you do not like the result, change the "Image type" or "Seed" and try again. Even for an illustration, "Photo" sometimes comes closer to the original. Using "Line art / diagram" on a colored picture may leave it unfinished.

### Splitting into layers, rasterizing, saving

| Button | What it does |
| --- | --- |
| Split into layers | Makes each part its own vector layer, inside a group (up to 60 parts) |
| Edit SVG code | Edits the SVG directly as text (for advanced users) |
| Rasterize | Turns it into an ordinary image layer. Its parts can no longer be edited |
| Save SVG / Copy | Saves / copies the selected layer as SVG |
| All vectors as one SVG | Saves all visible vector layers together (image layers are not included) |

Handle the resulting group with the buttons on its heading in the layer panel: "🔗" sets whether moving, resizing and rotating with the Select tool apply to all the layers together, and the two buttons to its right join them back into one and save the group as SVG (the down arrow). While 🔗 is on, a frame with handles surrounds the whole group. Flipping and typing an angle affect only the selected layer, even when 🔗 is on.

> **Caution**
> You cannot use the brush or bucket fill on a vector layer. To paint, add a new layer or convert it with "Rasterize". Using blur, background removal, upscaling, and so on turns it into an image layer automatically ("↩" brings it back).

> **Chapter summary**
> - The Image tab is a single layered canvas. Open images by drag and drop or "File Open"
> - To add text: "T" → click → type → OK. Enter is a new line; Ctrl+Enter confirms
> - Use Select's "✂ Crop" to crop and "⛶ Extend Canvas" to add margins
> - Save with "PNG", or "Project" if you will revise it. "Layout" sends it back to a panel
> - Extract the outline of a picture with Mask > "Vector" > "Trace", and use it for cut-outs and masks
> - Edit the colors and shapes of an SVG with the Vector tool. Converting an image to SVG is an AI redraw, so details change

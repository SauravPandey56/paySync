import type { Page } from "@playwright/test";

export interface Contrast { text: string; ratio: number; needed: number; colour: string; behind: string }

/**
 * Real contrast, for text on gradients that axe cannot judge. It photographs the page with the text made invisible,
 * then compares each text colour with the worst pixel that is really behind it. Looking at one part measures what is on screen.
 * The text has to vanish at once: where a colour has a transition, text still fading out would be photographed as its own background.
 */
export async function contrasts(page: Page, root = "body"): Promise<Contrast[]> {
  const fullPage = root === "body";
  const texts = await page.evaluate(([selector, whole]) => {
    const [x, y] = whole ? [scrollX, scrollY] : [0, 0];
    const ink = Object.assign(document.createElement("canvas"), { width: 1, height: 1 }).getContext("2d", { willReadFrequently: true })!;
    const rgba = (colour: string) => {
      ink.clearRect(0, 0, 1, 1);
      ink.fillStyle = colour;
      ink.fillRect(0, 0, 1, 1);
      return [...ink.getImageData(0, 0, 1, 1).data];
    };
    const found: Array<{ text: string; needed: number; colour: number[]; boxes: number[][] }> = [];
    const walker = document.createTreeWalker(document.querySelector(selector)!, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const node = walker.currentNode as Text;
      const element = node.parentElement!;
      // One pixel wide: only for screen readers at this width.
      if (element.offsetWidth <= 1) continue;
      if (!node.data.trim() || !element.checkVisibility({ visibilityProperty: true }) || element.closest("script, style, option, :disabled, .sr-only, #recharts_measurement_span")) continue;
      const range = document.createRange();
      range.selectNodeContents(node);
      const boxes = [...range.getClientRects()].filter((box) => box.width > 2 && box.height > 2).map((box) => [box.left + x, box.top + y, box.width, box.height]).filter(([, top]) => top! >= 0);
      if (boxes.length === 0) continue;
      const style = getComputedStyle(element);
      let opacity = 1;
      for (let at: Element | null = element; at; at = at.parentElement) opacity *= Number(getComputedStyle(at).opacity);
      const colour = rgba(element.closest("svg text") ? style.fill : style.color);
      const size = parseFloat(style.fontSize);
      found.push({ text: node.data.trim().slice(0, 40), needed: size >= 24 || (size >= 18.66 && Number(style.fontWeight) >= 700) ? 3 : 4.5, colour: [colour[0]!, colour[1]!, colour[2]!, (colour[3]! / 255) * opacity], boxes });
    }
    return found;
  }, [root, fullPage] as const);

  const hide = await page.addStyleTag({ content: "*, *::before, *::after { transition: none !important; color: transparent !important; text-shadow: none !important; } *::placeholder { color: transparent !important; } svg text, svg tspan { fill: transparent !important; }" });
  const picture = (await page.screenshot({ fullPage })).toString("base64");
  await hide.evaluate((element) => (element as Element).remove());

  const lab = await page.context().newPage();
  const measured = await lab.evaluate(async ([data, list]) => {
    const image = new Image();
    image.src = `data:image/png;base64,${data}`;
    await image.decode();
    const canvas = new OffscreenCanvas(image.width, image.height).getContext("2d", { willReadFrequently: true })!;
    canvas.drawImage(image, 0, 0);
    const light = (rgb: number[]) => rgb.map((value) => value / 255).map((value) => (value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4)).reduce((sum, value, index) => sum + value * [0.2126, 0.7152, 0.0722][index]!, 0);
    return list.map(({ colour, boxes, ...text }) => {
      let worst = { ratio: Infinity, behind: "" };
      for (const [x, y, width, height] of boxes as Array<[number, number, number, number]>) {
        const left = Math.max(0, Math.floor(x)), top = Math.max(0, Math.floor(y));
        const wide = Math.min(image.width - left, Math.ceil(width)), high = Math.min(image.height - top, Math.ceil(height));
        if (wide < 1 || high < 1) continue;
        const pixels = canvas.getImageData(left, top, wide, high).data;
        for (let at = 0; at < pixels.length; at += 12) {
          const behind = [pixels[at]!, pixels[at + 1]!, pixels[at + 2]!];
          const one = light(behind), two = light(behind.map((value, index) => colour[index]! * colour[3]! + value * (1 - colour[3]!)));
          const ratio = (Math.max(one, two) + 0.05) / (Math.min(one, two) + 0.05);
          if (ratio < worst.ratio) worst = { ratio, behind: behind.join() };
        }
      }
      return { ...text, ...worst, colour: colour.join() };
    });
  }, [picture, texts] as const);
  await lab.close();
  return measured.filter(({ ratio }) => ratio !== Infinity);
}

/** How well the focus ring on screen stands out: its colour against what is behind it, as the middle value of every pixel that it paints. */
export async function ringContrast(page: Page): Promise<number> {
  const clip = await page.evaluate(() => {
    const { left, top, right, bottom } = document.activeElement!.getBoundingClientRect();
    const [x, y] = [Math.max(0, left - 8), Math.max(0, top - 8)];
    return { x, y, width: Math.min(innerWidth, right + 8) - x, height: Math.min(innerHeight, bottom + 8) - y };
  });
  const photograph = async () => (await page.screenshot({ clip })).toString("base64");
  const ringed = await photograph();
  const ring = await page.evaluate(() => {
    const element = document.activeElement as HTMLElement;
    const colour = getComputedStyle(element).outlineColor;
    element.style.setProperty("outline-color", "transparent", "important");
    return colour;
  });
  const plain = await photograph();
  await page.evaluate(() => (document.activeElement as HTMLElement).style.removeProperty("outline-color"));
  return page.evaluate(async ({ pictures, ring }) => {
    const [one, two] = await Promise.all(pictures.map(async (data) => {
      const image = new Image();
      image.src = `data:image/png;base64,${data}`;
      await image.decode();
      const canvas = new OffscreenCanvas(image.width, image.height).getContext("2d")!;
      canvas.drawImage(image, 0, 0);
      return canvas.getImageData(0, 0, image.width, image.height).data;
    }));
    const ink = new OffscreenCanvas(1, 1).getContext("2d")!;
    ink.fillStyle = ring;
    ink.fillRect(0, 0, 1, 1);
    const light = (pixels: Uint8ClampedArray, at: number) => [0.2126, 0.7152, 0.0722].reduce((sum, weight, index) => { const value = pixels[at + index]! / 255; return sum + weight * (value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4); }, 0);
    const own = light(ink.getImageData(0, 0, 1, 1).data, 0);
    const ratios: number[] = [];
    for (let at = 0; at < one!.length; at += 4) {
      if ([0, 1, 2].every((index) => Math.abs(one![at + index]! - two![at + index]!) < 3)) continue;
      const behind = light(two!, at);
      ratios.push((Math.max(own, behind) + 0.05) / (Math.min(own, behind) + 0.05));
    }
    return ratios.sort((a, b) => a - b)[Math.floor(ratios.length / 2)] ?? 0;
  }, { pictures: [ringed, plain], ring });
}

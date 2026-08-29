// Photo -> per-item calorie and protein estimate, via the Claude Messages API.
//
// The request goes from this page straight to api.anthropic.com. That needs the
// `anthropic-dangerous-direct-browser-access` header and puts the API key in the
// browser, which is why this app is meant to stay personal and unpublished.
// Point API_BASE at your own proxy if you ever want the key off the device.

const API_BASE = 'https://api.anthropic.com';
const MODEL = 'claude-opus-5';
const MAX_EDGE = 1024;   // px; plenty for food recognition, keeps uploads small
const JPEG_QUALITY = 0.8;

const SYSTEM = `You estimate the nutritional content of food from a photograph, for a personal food diary.

Break the meal into the distinct foods you can see and estimate each one separately.

Estimating portions:
- Use visible references for scale: plate and bowl diameters, cutlery, cans, hands, packaging.
- A standard dinner plate is about 27cm across; a side plate about 20cm.
- If the photo shows packaging or a label, trust it over visual estimation.
- When a food is only partly visible or the depth is ambiguous, assume a typical serving
  rather than an extreme one.

Reporting:
- calories are kcal for the portion actually shown, not per 100g.
- protein_g, carbs_g and fat_g are grams for that same portion.
- serving describes the portion you assumed, e.g. "1 cup cooked, ~200g" or "2 thighs, ~180g".
- Set confidence to "low" when the photo is unclear, the portion is genuinely ambiguous,
  or a hidden ingredient (oil, sauce, dressing) could move the number a lot.
- Put anything the user should double-check in notes — hidden fats, an assumed
  cooking method, an item you are unsure you identified correctly. Keep it under 200
  characters and leave it empty when you have nothing useful to add.

If the image contains no food at all, return an empty items array and say so in notes.
These are estimates from a picture, so aim for a sensible central guess rather than
false precision.`;

const SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['items', 'confidence', 'notes'],
  properties: {
    items: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['name', 'serving', 'calories', 'protein_g', 'carbs_g', 'fat_g'],
        properties: {
          name: { type: 'string', description: 'Short name of the food, e.g. "Grilled chicken thigh"' },
          serving: { type: 'string', description: 'The portion assumed, e.g. "~180g, 2 thighs"' },
          calories: { type: 'number', description: 'kcal for the portion shown' },
          protein_g: { type: 'number' },
          carbs_g: { type: 'number' },
          fat_g: { type: 'number' },
        },
      },
    },
    confidence: { type: 'string', enum: ['low', 'medium', 'high'] },
    notes: { type: 'string', description: 'Caveats worth checking, or empty' },
  },
};

/* ---------------- image preparation ---------------- */

/**
 * Downscale and re-encode as JPEG. Phone photos are 3-4MB of detail the model does not
 * need; this keeps requests fast and cheap, and normalises HEIC/PNG to one media type.
 */
export async function prepareImage(file) {
  let bitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    throw new Error('That file is not an image this browser can read. Try taking the photo again.');
  }
  const scale = Math.min(1, MAX_EDGE / Math.max(bitmap.width, bitmap.height));
  const w = Math.max(1, Math.round(bitmap.width * scale));
  const h = Math.max(1, Math.round(bitmap.height * scale));

  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  canvas.getContext('2d').drawImage(bitmap, 0, 0, w, h);
  bitmap.close?.();

  const blob = await new Promise((resolve, reject) => {
    canvas.toBlob(b => (b ? resolve(b) : reject(new Error('Could not read that image.'))),
      'image/jpeg', JPEG_QUALITY);
  });

  const base64 = await new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).split(',')[1]);
    r.onerror = () => reject(new Error('Could not read that image.'));
    r.readAsDataURL(blob);
  });

  return { blob, base64, mediaType: 'image/jpeg' };
}

/* ---------------- API call ---------------- */

function friendlyError(status, body) {
  const detail = body?.error?.message || '';
  if (status === 401) return 'That API key was rejected. Check it in Settings.';
  if (status === 403) return 'That API key is not allowed to use this model.';
  if (status === 429) return 'Rate limited by the API — wait a moment and try again.';
  if (status === 400 && /credit|balance/i.test(detail)) return 'Your Anthropic account is out of credit.';
  if (status >= 500) return 'The API had a server error. Try again in a moment.';
  return detail || `The API returned an error (${status}).`;
}

/**
 * @returns {Promise<{items: Array, confidence: string, notes: string}>}
 */
export async function estimateFromImage({ base64, mediaType }, { apiKey, effort = 'medium', signal, hint = '' }) {
  if (!apiKey) throw new Error('Add your Anthropic API key in Settings to estimate from photos.');

  const text = hint.trim()
    ? `Estimate the nutrition of this meal. The user adds: ${hint.trim()}`
    : 'Estimate the nutrition of this meal.';

  let res;
  try {
    res = await fetch(`${API_BASE}/v1/messages`, {
      method: 'POST',
      signal,
      headers: {
        'content-type': 'application/json',
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01',
        'anthropic-dangerous-direct-browser-access': 'true',
      },
      body: JSON.stringify({
        model: MODEL,
        max_tokens: 8000,
        system: SYSTEM,
        output_config: {
          effort,
          format: { type: 'json_schema', schema: SCHEMA },
        },
        messages: [{
          role: 'user',
          content: [
            { type: 'image', source: { type: 'base64', media_type: mediaType, data: base64 } },
            { type: 'text', text },
          ],
        }],
      }),
    });
  } catch (err) {
    if (err?.name === 'AbortError') throw err;
    throw new Error('Could not reach the API. Check your connection.');
  }

  if (!res.ok) {
    const body = await res.json().catch(() => null);
    throw new Error(friendlyError(res.status, body));
  }

  const data = await res.json();

  if (data.stop_reason === 'refusal') {
    throw new Error('Claude declined to analyse that image. Try a different photo or log it manually.');
  }
  if (data.stop_reason === 'max_tokens') {
    throw new Error('The estimate was cut off. Try a simpler photo, or log it manually.');
  }

  const raw = (data.content || []).filter(b => b.type === 'text').map(b => b.text).join('');
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error('Could not read the estimate that came back. Try again.');
  }

  return {
    items: Array.isArray(parsed.items) ? parsed.items : [],
    confidence: parsed.confidence || 'medium',
    notes: parsed.notes || '',
  };
}

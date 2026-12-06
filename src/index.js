const REPO = "Kopuz-org/themes";
const FILE = "index.json";
const REQUIRED_VARS = ["bg", "text", "accent"];
const HEX_COLOR = /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;
const VAR_KEY = /^[a-zA-Z0-9_-]{1,64}$/;
const MAX_BODY_BYTES = 32 * 1024;
const MAX_VARS = 128;

const json = (data, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
  });

const slugFor = (name) =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "") || "community-theme";

const decodeBase64Utf8 = (b64) => {
  const binary = atob(b64.replace(/\n/g, ""));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return new TextDecoder().decode(bytes);
};

const encodeBase64Utf8 = (text) => {
  const bytes = new TextEncoder().encode(text);
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary);
};

const githubHeaders = (token) => ({
  authorization: `Bearer ${token}`,
  accept: "application/vnd.github+json",
  "user-agent": "kopuz-themes-worker",
  "content-type": "application/json",
});

async function readIndex(token) {
  const res = await fetch(`https://api.github.com/repos/${REPO}/contents/${FILE}`, {
    headers: githubHeaders(token),
  });
  if (!res.ok) return null;
  const file = await res.json();
  const parsed = JSON.parse(decodeBase64Utf8(file.content));
  const themes = Array.isArray(parsed.themes) ? parsed.themes : [];
  return { sha: file.sha, themes };
}

function validateSubmission(body) {
  if (!body || typeof body !== "object") return { error: "Invalid JSON payload" };

  const name = String(body.name ?? "").trim();
  const author = String(body.author ?? "").trim();
  const description = String(body.description ?? "").trim();
  const rawVars = body.vars;

  if (!name) return { error: "Theme name is required" };
  if ([...name].length > 64) return { error: "Theme name is too long" };
  if (!author) return { error: "Author name is required" };
  if ([...author].length > 64) return { error: "Author name is too long" };
  if ([...description].length > 240) return { error: "Description is too long" };

  if (!rawVars || typeof rawVars !== "object" || Array.isArray(rawVars)) {
    return { error: "Theme colors are required" };
  }
  const entries = Object.entries(rawVars);
  if (entries.length > MAX_VARS) {
    return { error: "Too many theme color variables" };
  }

  const vars = {};
  for (const [k, v] of entries) {
    if (!VAR_KEY.test(k)) return { error: `Invalid color key: ${k}` };
    if (typeof v !== "string" || !HEX_COLOR.test(v)) {
      return { error: `Invalid hex color for ${k}` };
    }
    vars[k] = v;
  }
  for (const req of REQUIRED_VARS) {
    if (!(req in vars)) return { error: `Missing required color: ${req}` };
  }

  return { value: { name, author, description, vars } };
}

async function handlePublish(request, env) {
  if (!env.GITHUB_TOKEN) {
    return new Response("Server missing GITHUB_TOKEN", { status: 500 });
  }

  const rawText = await request.text();
  if (rawText.length > MAX_BODY_BYTES) {
    return new Response("Payload too large", { status: 413 });
  }

  let body;
  try {
    body = JSON.parse(rawText);
  } catch {
    return new Response("Invalid JSON", { status: 400 });
  }

  const checked = validateSubmission(body);
  if (checked.error) return new Response(checked.error, { status: 400 });
  const { name, author, description, vars } = checked.value;

  for (let attempt = 0; attempt < 2; attempt++) {
    const current = await readIndex(env.GITHUB_TOKEN);
    if (!current) {
      return new Response("Failed to read theme index", { status: 502 });
    }

    const base = slugFor(name);
    let id = base;
    for (let n = 2; current.themes.some((t) => t.id === id); n++) {
      id = `${base}-${n}`;
    }

    const listing = { id, name, author, description, vars };
    const updated = { schema: 1, themes: [...current.themes, listing] };
    const content = encodeBase64Utf8(JSON.stringify(updated, null, 2) + "\n");

    const putRes = await fetch(`https://api.github.com/repos/${REPO}/contents/${FILE}`, {
      method: "PUT",
      headers: githubHeaders(env.GITHUB_TOKEN),
      body: JSON.stringify({
        message: `themes: add ${name} by ${author}`,
        content,
        sha: current.sha,
      }),
    });

    if (putRes.status === 409 && attempt === 0) continue;
    if (!putRes.ok) {
      return new Response("Failed to publish theme", { status: 502 });
    }

    return json(listing, 201);
  }

  return new Response("Conflict publishing theme, please retry", { status: 409 });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (request.method === "POST" && url.pathname === "/api/themes") {
      return handlePublish(request, env);
    }

    if (
      request.method === "GET" &&
      (url.pathname === "/index.json" || url.pathname === "/api/themes")
    ) {
      const upstream = await fetch(
        `https://raw.githubusercontent.com/${REPO}/main/${FILE}`
      );
      if (!upstream.ok) {
        return new Response("Theme index unavailable", { status: 502 });
      }
      return new Response(upstream.body, {
        status: 200,
        headers: {
          "content-type": "application/json; charset=utf-8",
          "cache-control": "public, max-age=60",
        },
      });
    }

    return new Response("Not Found", { status: 404 });
  },
};

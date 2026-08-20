// LogImage 描述从日志正文里解析出的一张可预览图片。
export interface LogImage {
    key: string;
    dataURL?: string; // 内联 base64 图片，可直接渲染
    remoteURL?: string; // 远端图片地址，需要经服务端中转
}

const MAX_IMAGES = 32; // 单个正文最多解析的图片数量，避免超长对话拖慢弹窗
const MAX_DEPTH = 16;
const DATA_IMAGE_PREFIX = 'data:image/';
const HTTP_URL = /^https?:\/\//i;
const IMAGE_EXTENSION = /\.(?:png|jpe?g|gif|webp|bmp|avif|svg|heics?|heif|tiff?)(?:[?#]|$)/i;
// IMAGE_HINT 用于在解析 JSON 前快速排除不含图片的正文。
const IMAGE_HINT = /"(?:image|image_url|imageUrl|input_image|inline_data|inlineData|file_data|fileData|b64_json)"|data:image\/|\.(?:png|jpe?g|gif|webp|bmp|avif|svg|heic|heif|tiff)/i;

// imageProxyURL 构造服务端图片中转地址，useUpstreamProxy 时服务端再经系统代理拉取。
export function imageProxyURL(remoteURL: string, useUpstreamProxy = false) {
    const params = new URLSearchParams({ url: remoteURL });
    if (useUpstreamProxy) params.set('proxy', 'true');
    return `/api/v1/image?${params.toString()}`;
}

// imageLabel 返回缩略图与查看层上展示的简短来源说明。
export function imageLabel(image: LogImage, inlineText: string) {
    if (!image.remoteURL) return inlineText;
    try {
        return new URL(image.remoteURL).host;
    } catch {
        return image.remoteURL;
    }
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

// buildDataURL 把带 mime 的 base64 片段拼成可直接渲染的 data URL。
function buildDataURL(mime: unknown, data: unknown) {
    if (typeof data !== 'string' || data === '') return undefined;
    if (data.startsWith('data:')) return data.startsWith(DATA_IMAGE_PREFIX) ? data : undefined;
    let mimeType = 'image/png';
    if (typeof mime === 'string' && mime !== '') {
        mimeType = mime.includes('/') ? mime : `image/${mime}`;
    }
    if (!mimeType.startsWith('image/')) return undefined;
    return `data:${mimeType};base64,${data}`;
}

// collectLogImages 遍历已解析的正文，按各家协议的图片结构提取可预览地址。
export function collectLogImages(body: unknown): LogImage[] {
    const images: LogImage[] = [];
    const seen = new Set<string>();

    const add = (value: string | undefined) => {
        if (!value || images.length >= MAX_IMAGES || seen.has(value)) return;
        seen.add(value);
        // key 混入截断后的地址，切换图片时查看层才会重新挂载。
        const key = `${images.length}-${value.slice(0, 96)}`;
        images.push(value.startsWith('data:') ? { key, dataURL: value } : { key, remoteURL: value });
    };

    const addURLCandidate = (value: unknown) => {
        if (typeof value !== 'string') return;
        if (value.startsWith(DATA_IMAGE_PREFIX) || HTTP_URL.test(value)) add(value);
    };

    const addKnownShapes = (node: Record<string, unknown>) => {
        // OpenAI Chat / Responses: {type: 'image_url', image_url: {url}} 与 {type: 'input_image', image_url}
        for (const value of [node.image_url, node.imageUrl]) {
            if (isRecord(value)) addURLCandidate(value.url);
            else addURLCandidate(value);
        }

        // Anthropic: {type: 'image', source: {type: 'base64' | 'url', ...}}
        if (node.type === 'image' && isRecord(node.source)) {
            addURLCandidate(node.source.url);
            add(buildDataURL(node.source.media_type ?? node.source.mediaType, node.source.data));
        }

        // Gemini: {inline_data: {mime_type, data}} 与 {file_data: {file_uri}}
        const inlineData = node.inline_data ?? node.inlineData;
        if (isRecord(inlineData)) add(buildDataURL(inlineData.mime_type ?? inlineData.mimeType, inlineData.data));
        const fileData = node.file_data ?? node.fileData;
        if (isRecord(fileData)) addURLCandidate(fileData.file_uri ?? fileData.fileUri);

        // OpenAI Images: {b64_json, output_format}
        add(buildDataURL(node.output_format ?? node.outputFormat, node.b64_json));

        // 兜底：形如图片文件的普通链接字段
        for (const key of ['url', 'image', 'image_uri', 'imageUri', 'src']) {
            const value = node[key];
            if (typeof value === 'string' && HTTP_URL.test(value) && IMAGE_EXTENSION.test(value)) add(value);
        }
    };

    const walk = (value: unknown, depth: number) => {
        if (images.length >= MAX_IMAGES || depth > MAX_DEPTH) return;
        if (typeof value === 'string') {
            if (value.startsWith(DATA_IMAGE_PREFIX)) add(value);
            return;
        }
        if (Array.isArray(value)) {
            for (const item of value) walk(item, depth + 1);
            return;
        }
        if (!isRecord(value)) return;
        addKnownShapes(value);
        for (const item of Object.values(value)) walk(item, depth + 1);
    };

    walk(body, 0);
    return images;
}

// collectImagesFromBody 解析日志正文并提取其中的图片，正文无图片线索时跳过解析。
export function collectImagesFromBody(content: string | object | undefined): LogImage[] {
    if (content === undefined || content === '') return [];
    if (typeof content !== 'string') return collectLogImages(content);
    if (!IMAGE_HINT.test(content)) return [];
    try {
        return collectLogImages(JSON.parse(content));
    } catch {
        return [];
    }
}

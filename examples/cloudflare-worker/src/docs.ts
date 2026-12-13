import { z } from 'zod';
import { operations } from './operations';
import { authEndpoints } from './auth';

export function catalog() {
  return Array.from(operations, ([name, op]) => {
    const { $schema, ...input } = z.toJSONSchema(op.schema, { io: 'input' });
    return { path: '/api/music/' + name, summary: op.summary, access: op.access, methods: op.methods, input };
  });
}

const text = { type: 'string' };
const track = {
  type: 'object', properties: {
    id: text, type: text, title: text, subtitle: text, thumbnail: text,
    artists: { type: 'array', items: { type: 'object', properties: { id: text, name: text } } },
    album: { type: 'object', properties: { id: text, name: text } },
    duration: { type: 'object', properties: { text, seconds: { type: 'number' } } }
  }
};
const format = { type: 'object', properties: { itag: { type: 'integer' }, mime_type: text, bitrate: { type: 'number' } } };
const schemas = {
  Error: { type: 'object', required: ['ok','error'], properties: {
    ok: { const: false }, error: { type: 'object', required: ['code','message'], properties: { code: text, message: text, details: {} } }
  } },
  List: { type: 'object', properties: { items: { type: 'array', items: track }, continuation: { type: ['string','null'] } } },
  Playback: { type: 'object', required: ['id','url','stream_url','format'], properties: {
    id: text, title: text, url: text, stream_url: text, expires: text, format, music_url: text, public_fallback: {type:'boolean'}, end_accessible: { type: ['boolean','null'] }, whole_url: text, preview_url: text
  } },
  Lyrics: { type: 'object', properties: { lyrics: text, source: { type: ['string','null'] },
    lines: {type:'array',items:{type:'object',properties:{time:{type:'number',description:'起始秒数'},text}}} } },
  Formats: { type: 'object', properties: { id: text, title: text, formats: { type: 'array', items: format } } }
};

function resultSchema(name: string) {
  if (['getInfo','getTab'].includes(name)) return {};
  if (['addToWatchHistory','updateWatchTime'].includes(name)) return { type: 'object', properties: { success: { type: 'boolean' } } };
  const schema = name === 'play' ? 'Playback' : name === 'getLyrics' ? 'Lyrics' : name === 'formats' ? 'Formats' : 'List';
  return { $ref: '#/components/schemas/' + schema };
}

export function openapi(privateReads: boolean) {
  const paths: Record<string, Record<string, unknown>> = {};
  for (const { path, summary, access, methods, input } of catalog()) {
    const name = path.slice('/api/music/'.length);
    const binary = name === 'stream' || name === 'download';
    const parameters = Object.entries(input.properties ?? {}).map(([name, schema]) => ({
      name, in: 'query', schema, required: !!input.required?.includes(name)
    }));
    const range = { name: 'Range', in: 'header', schema: { type: 'string', example: 'bytes=0-1023' } };
    const content = name === 'cover' ? { 'image/*': {} } : binary ? { 'audio/*': {} } : name === 'dash' ? { 'application/dash+xml': { schema: text } }
      : { 'application/json': { schema: { type: 'object', required: ['ok','data'], properties: {
        ok: { const: true }, data: resultSchema(name)
      } } } };
    paths[path] = {};
    for (const method of methods) {
      const responses: Record<string, unknown> = {
        200: { description: '成功', ...(method !== 'HEAD' && { content }) },
        default: { description: '请求失败', content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } } }
      };
      if (binary) {
        responses[206] = { description: '分段音频', ...(method !== 'HEAD' && { content }) };
        responses[416] = { description: '字节范围不可用' };
      }
      if (name === 'dash') responses[302] = { description: '上游直播清单' };
      paths[path][method.toLowerCase()] = {
        operationId: method.toLowerCase() + '_' + name,
        summary, 'x-access': access, responses,
        security: access === 'history' || privateReads ? [{bearer:[]}]
          : [...(access==='read'?[{}]:[]),{bearer:[]},{siteSession:[]},{googleAccess:[]}],
        parameters: [...(method === 'POST' ? [] : parameters), ...(binary ? [range] : [])],
        ...(method === 'POST' ? { requestBody: { required: true, content: { 'application/json': { schema: input } } } } : {})
      };
    }
  }
  for (const [method,path,summary] of authEndpoints) {
    const redirect = path.startsWith('/api/auth/google/');
    const post = method === 'POST';
    paths[path] = { [method.toLowerCase()]: {
      summary,
      ...(post && { security:[{siteSession:[]}], requestBody:{ required:true, content:{ 'application/json':{schema:{type:'object'}} } } }),
      responses: {
        [redirect?303:200]: { description:redirect?'跳转至 Google 或本站':'成功' },
        default: {description:'未授权或站点尚未配置 Google OAuth'}
      }
    }};
  }
  return {
    openapi: '3.1.0', info: { title: 'YouTube Music API', version: '1.0.0' }, paths,
    components: { schemas, securitySchemes: {
      bearer: { type: 'http', scheme: 'bearer', description:'本站 API 令牌或部署密钥' },
      googleAccess: {type:'apiKey',in:'header',name:'X-Google-Access-Token',description:'仅用于可信服务端的 Google 短期 OAuth 访问令牌'},
      siteSession: {type:'apiKey',in:'cookie',name:'__Host-ytm_session'}
    } }
  };
}

import { LANGUAGES, newItem, newVariant, textBlock, uid, type Language, type Tone } from './model.ts'

type Copy = Record<Language, string>
interface Starter {
  title: [string, string]
  reference: string
  fields: ('name' | 'brand' | 'product')[]
  tone: Tone
  subject: Copy
  body: Copy
}

const fields = {
  name: ['对方称呼', 'Recipient name'],
  brand: ['品牌名称', 'Brand name'],
  product: ['产品名称', 'Product name'],
} as const

export const starters: Starter[] = [
  {
    title: ['首次联系达人', 'Creator outreach'], fields: ['name', 'brand'], tone: 'Friendly',
    reference: '首次建联，介绍品牌，询问对方是否愿意了解合作方向。',
    subject: { 'en-US': 'Creator collaboration with {brand}', es: 'Posible colaboración con {brand}', 'zh-CN': '{brand} 达人合作邀约' },
    body: {
      'en-US': 'Hi {name}, I’m reaching out from {brand}. Would you be open to hearing a little about a potential collaboration? I’d be happy to send a short brief.',
      es: 'Hola, {name}. Te escribo de parte de {brand}. ¿Te interesaría conocer una propuesta de colaboración? Con gusto te envío un breve resumen.',
      'zh-CN': '{name}，你好！我是 {brand} 的商务。想和你聊聊内容合作，方便的话，我可以先发一份简短介绍给你。',
    },
  },
  {
    title: ['询问达人报价', 'Ask for creator rates'], fields: ['name'], tone: 'Professional',
    reference: '询问一条短视频的报价，单独确认素材使用权和付费投放授权。',
    subject: { 'en-US': 'Rates and usage rights for a short video', es: 'Tarifa y derechos de uso de un vídeo corto', 'zh-CN': '短视频报价及使用授权' },
    body: {
      'en-US': 'Hi {name}, could you share your rate for one short-form video and what that rate includes? If paid ad usage is priced separately, could you include the fee and usage period?',
      es: 'Hola, {name}. ¿Podrías compartir tu tarifa por un vídeo corto y lo que incluye? Si el uso en anuncios se cobra aparte, ¿me indicarías el coste y el plazo de uso?',
      'zh-CN': '{name}，你好，想了解你一条短视频的报价和包含的交付内容。如果付费投放需要另外授权，方便一起说明费用和使用期限吗？',
    },
  },
  {
    title: ['寄样后跟进', 'Follow up on a sample'], fields: ['name', 'product'], tone: 'Friendly',
    reference: '跟进样品是否收到，邀请达人反馈，不预设已签收或承诺发帖。',
    subject: { 'en-US': 'Checking in on the {product} sample', es: 'Seguimiento de la muestra de {product}', 'zh-CN': '跟进 {product} 样品' },
    body: {
      'en-US': 'Hi {name}, did the {product} sample reach you? If you’ve had a chance to try it, I’d love to hear what you think. Let me know if you need any product details.',
      es: 'Hola, {name}. ¿Te llegó la muestra de {product}? Si ya la probaste, me encantaría saber qué te pareció. Avísame si necesitas más información sobre el producto.',
      'zh-CN': '{name}，你好，想确认一下 {product} 的样品收到了吗？如果已经试用过，很想听听你的感受。需要产品资料也可以告诉我。',
    },
  },
  {
    title: ['外贸询盘确认', 'Clarify a product inquiry'], fields: ['name', 'product'], tone: 'Professional',
    reference: '客户询价后，确认数量和收货目的地，方便准备报价。',
    subject: { 'en-US': 'Details for your {product} quote', es: 'Datos para la cotización de {product}', 'zh-CN': '{product} 报价信息确认' },
    body: {
      'en-US': 'Hi {name}, thank you for asking about {product}. What quantity do you have in mind, and which city and country would we be shipping to? Those details will help me prepare your quote.',
      es: 'Hola, {name}. Gracias por tu interés en {product}. ¿Qué cantidad necesitas y a qué ciudad y país se enviaría el pedido? Con esos datos podré preparar la cotización.',
      'zh-CN': '{name}，你好，感谢你咨询 {product}。请问预计采购多少，收货城市和国家是哪里？我可以根据这些信息为你准备报价。',
    },
  },
]

export function createStarter(starter: Starter, workspace: string, folder: string | null, language: Language, englishUI: boolean) {
  const item = newItem(workspace, folder, language, 'template')
  item.title = starter.title[englishUI ? 1 : 0]
  item.reference = starter.reference
  item.variables = starter.fields.map(key => ({ id: uid(), key, label: fields[key][englishUI ? 1 : 0], kind: 'text', required: true }))
  item.variants = [language, ...LANGUAGES.filter(other => other !== language)].flatMap(lang =>
    (['general', 'gmail'] as const).map(platform => {
      const variant = newVariant(lang)
      variant.platform = platform
      variant.tone = starter.tone
      variant.fields.body = [textBlock(starter.body[lang])]
      if (platform === 'gmail') variant.fields.subject = [textBlock(starter.subject[lang])]
      return variant
    }))
  return item
}

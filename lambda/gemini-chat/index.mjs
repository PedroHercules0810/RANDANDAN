import crypto from 'node:crypto';
import { Agent, tool } from '@strands-agents/sdk';
import { GoogleModel } from '@strands-agents/sdk/models/google';

const REGION = process.env.AWS_REGION || 'us-east-1';
const COGNITO_USER_POOL_ID = process.env.COGNITO_USER_POOL_ID || 'us-east-1_BlTSoVg3o';
const COGNITO_APP_CLIENT_ID = process.env.COGNITO_APP_CLIENT_ID || '70tt8vqjs25aecfgs9ncvsedcs';
const COGNITO_ISSUER = `https://cognito-idp.${REGION}.amazonaws.com/${COGNITO_USER_POOL_ID}`;
const COGNITO_JWKS_URL = `${COGNITO_ISSUER}/.well-known/jwks.json`;
const NTP_REFERENCE_URL = 'https://relogio.ntp.br/horacerta/glight.php';
const NTP_SYNC_URL = 'https://relogio.ntp.br/horacerta/s.php?zone=-3';

// Chaves públicas RSA (JWKS) oficiais do User Pool us-east-1_BlTSoVg3o para validação instantânea sem timeout de rede
const EMBEDDED_COGNITO_JWKS = [
  {
    alg: 'RS256',
    e: 'AQAB',
    kid: '+YQdmtH8JtQH/0Y6Tk4AkNCE0KmRNKwIq5T3EXI7W5Y=',
    kty: 'RSA',
    n: '8QMsyjafTTh6xQrvnSjok-74MokTV1kUdb9JMrOpB5SeQuBjzRi01DySXqK_Ecmhro9FjAM60nfVTntN4cSUowL-6i4U3ZpNLjhcu6yZpau6K-6Wc6nI7q56YNRRTqf3bjUBNLcgYVRUeEOpkk8yI_JmGCXnaTZ_DsE5btoh_1JFGUgVbM7edvMjjbIwqqQYU6DvsSzKQVKgUWptlq_cVqyfOgyv3EqvOuC753H-hynpiK8GvA1LiwUMw_prMDG5zClHdfTb7_Socacr5u9WpnUqLI6fMmSZaHrPojBLw3uXYsOxpif6Yy-rSLQ-1MielLUwLwqsWBWFfDZDjYdp8w',
    use: 'sig',
  },
  {
    alg: 'RS256',
    e: 'AQAB',
    kid: 'EjMW3NG424zjW5xdDzE2dUMvT9FOn85Fj8FDL7N8oUQ=',
    kty: 'RSA',
    n: 'zJLXn86UCh8fTzrDdxGSGHJvp6j4XqYqQWzuh5LhW8pvbyZ-i-dkj-1QtBOL05jP_Q9me0RZGfWj5dY4wGgufIHTk9NFimdUiKnkvV6mKmcqxjUldDPHi72ibagmzlYbZEjVxW0RQ9xJEybA12pIsR--ROhp7_DwTPRibYgcEOQ_WRu3Iv_lDee1nHIkzgeaE8n_mi0SO3vLFbf2ojY6l-t9sHCNgRe5QxBuMgXeb0kSpKC7ObguNy96XkYr1HvCa_-UOk0msLrfz7CbOJnWGsEaQvEdnOMjyojuRmd_1MD0l-6KOuBeFH_WWnsMXMiGbSagLh9FsxQ1PGhGeNj3cQ',
    use: 'sig',
  },
];

let cachedJwksKeys = [...EMBEDDED_COGNITO_JWKS];

async function getCognitoJwks(requiredKid) {
  if (cachedJwksKeys.some((k) => k.kid === requiredKid)) {
    return cachedJwksKeys;
  }
  const res = await withTimeout(fetch(COGNITO_JWKS_URL), 2500, 'CognitoJWKS');
  if (!res.ok) throw new Error(`Falha ao baixar JWKS do Cognito (HTTP ${res.status})`);
  const data = await res.json();
  if (Array.isArray(data?.keys) && data.keys.length > 0) {
    cachedJwksKeys = data.keys;
  }
  return cachedJwksKeys;
}

/**
 * Valida criptograficamente (RS256 via JWKS oficial do Cognito) se o token JWT
 * foi emitido pelo User Pool do AWS Cognito configurado e ainda não expirou.
 */
async function verifyCognitoJwtToken(rawToken) {
  const token = String(rawToken || '').replace(/^Bearer\s+/i, '').trim();
  const parts = token.split('.');
  if (parts.length !== 3) return null;

  try {
    const header = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf-8'));
    const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf-8'));

    if (payload.iss !== COGNITO_ISSUER) return null;
    if (payload.exp && Date.now() >= Number(payload.exp) * 1000) return null;

    const audience = payload.aud || payload.client_id;
    if (audience && audience !== COGNITO_APP_CLIENT_ID) return null;

    const keys = await getCognitoJwks(header.kid);
    const jwk = keys.find((k) => k.kid === header.kid);
    if (!jwk) return null;

    const publicKey = crypto.createPublicKey({ key: jwk, format: 'jwk' });
    const signingInput = Buffer.from(`${parts[0]}.${parts[1]}`, 'utf-8');
    const signature = Buffer.from(parts[2], 'base64url');
    const isValid = crypto.verify('RSA-SHA256', signingInput, publicKey, signature);

    return isValid ? payload : null;
  } catch (err) {
    console.warn('[Strands Agent Lambda] Falha na validação JWT do Cognito:', err?.message || err);
    return null;
  }
}

let cachedDynamoModule = null;
let cachedDynamoClient = null;
let cachedTableSchema = null;

async function getDynamo() {
  if (!cachedDynamoModule) {
    cachedDynamoModule = await import('@aws-sdk/client-dynamodb');
    cachedDynamoClient = new cachedDynamoModule.DynamoDBClient({ region: REGION });
  }
  return { ...cachedDynamoModule, dynamo: cachedDynamoClient };
}

function withTimeout(promise, ms, label) {
  return Promise.race([
    promise,
    new Promise((_, reject) =>
      setTimeout(() => reject(new Error(`Timeout de ${ms}ms atingido em ${label}`)), ms),
    ),
  ]);
}

async function resolveDynamoTableSchema() {
  if (cachedTableSchema) return cachedTableSchema;
  const { dynamo, ListTablesCommand, DescribeTableCommand } = await getDynamo();

  let tableName =
    process.env.DYNAMODB_TABLE_NAME ||
    process.env.DYNAMODB_TABLE ||
    process.env.TABLE_NAME ||
    '';

  if (!tableName) {
    try {
      const { TableNames } = await dynamo.send(new ListTablesCommand({}));
      if (Array.isArray(TableNames) && TableNames.length > 0) {
        const preferred = TableNames.find((name) =>
          /profile|user|randandan|pilot|chat/i.test(name),
        );
        tableName = preferred || TableNames[0];
      }
    } catch (err) {
      console.warn('[Strands Agent Lambda] Aviso ao listar tabelas DynamoDB:', err?.message || err);
    }
  }

  if (!tableName) {
    tableName = 'profile';
  }

  let hashKeyName = process.env.DYNAMODB_PK_NAME || 'username';
  let rangeKeyName = null;
  let rangeKeyType = 'S';

  try {
    const { Table } = await dynamo.send(new DescribeTableCommand({ TableName: tableName }));
    const keySchema = Table?.KeySchema || [];
    const attrDefs = Table?.AttributeDefinitions || [];

    const hashEntry = keySchema.find((k) => k.KeyType === 'HASH');
    if (hashEntry?.AttributeName) hashKeyName = hashEntry.AttributeName;

    const rangeEntry = keySchema.find((k) => k.KeyType === 'RANGE');
    if (rangeEntry?.AttributeName) {
      rangeKeyName = rangeEntry.AttributeName;
      const def = attrDefs.find((a) => a.AttributeName === rangeKeyName);
      if (def?.AttributeType) rangeKeyType = def.AttributeType;
    }
  } catch (err) {
    console.warn(`[Strands Agent Lambda] Aviso DescribeTable (${tableName}):`, err?.message || err);
  }

  cachedTableSchema = { tableName, hashKeyName, rangeKeyName, rangeKeyType };
  return cachedTableSchema;
}

function buildDynamoKey(schema, username) {
  const key = { [schema.hashKeyName]: { S: String(username) } };
  if (schema.rangeKeyName) {
    key[schema.rangeKeyName] = schema.rangeKeyType === 'N' ? { N: '0' } : { S: 'profile' };
  }
  return key;
}

/**
 * Carrega o histórico de mensagens anteriores do usuário diretamente do DynamoDB
 * para alimentar a memória de conversação do Strands Agent.
 */
async function loadPreviousMessagesFromDynamoDB(username) {
  if (!username) return [];
  try {
    const { dynamo, GetItemCommand } = await getDynamo();
    const schema = await resolveDynamoTableSchema();
    const key = buildDynamoKey(schema, username);
    const res = await dynamo.send(
      new GetItemCommand({
        TableName: schema.tableName,
        Key: key,
      }),
    );

    const listAttr = res.Item?.messages;
    if (!listAttr?.L || !Array.isArray(listAttr.L)) return [];

    return listAttr.L.map((item) => {
      const m = item?.M || {};
      return {
        role: m.role?.S === 'user' ? 'user' : 'model',
        text: m.text?.S || '',
      };
    }).filter((m) => Boolean(m.text));
  } catch (err) {
    console.warn('[Strands Agent Lambda] Aviso ao ler histórico do DynamoDB:', err?.message || err);
    return [];
  }
}

async function appendChatTurnToDynamoDB(username, userText, modelReplyText, timestampIso) {
  if (!username) return false;
  try {
    const { dynamo, UpdateItemCommand } = await getDynamo();
    const schema = await resolveDynamoTableSchema();
    const key = buildDynamoKey(schema, username);

    const newMessages = [
      {
        M: {
          id: { S: `user-${Date.now()}` },
          role: { S: 'user' },
          sender: { S: String(username) },
          text: { S: String(userText) },
          timestamp: { S: timestampIso },
        },
      },
      {
        M: {
          id: { S: `model-${Date.now() + 1}` },
          role: { S: 'model' },
          sender: { S: 'Chefe de Box (Strands Agent + Gemini)' },
          text: { S: String(modelReplyText) },
          timestamp: { S: timestampIso },
        },
      },
    ];

    await dynamo.send(
      new UpdateItemCommand({
        TableName: schema.tableName,
        Key: key,
        UpdateExpression:
          'SET messages = list_append(if_not_exists(messages, :empty_list), :new_msgs), updatedAt = :u',
        ExpressionAttributeValues: {
          ':empty_list': { L: [] },
          ':new_msgs': { L: newMessages },
          ':u': { S: timestampIso },
        },
      }),
    );
    console.log(
      `[Strands Agent Lambda] Mensagens salvas no DynamoDB (tabela=${schema.tableName}, ${schema.hashKeyName}="${username}")`,
    );
    return true;
  } catch (err) {
    console.warn('[Strands Agent Lambda] Falha ao salvar mensagens no DynamoDB:', err?.message || err);
    return false;
  }
}

/**
 * Consulta a Hora Legal Brasileira atual usando como referência oficial
 * https://relogio.ntp.br/horacerta/glight.php (e seu endpoint s.php?zone=-3).
 */
async function fetchOfficialBrazilTimeFromNtpBr() {
  try {
    const [pageRes, syncRes] = await Promise.all([
      withTimeout(fetch(NTP_REFERENCE_URL), 2500, 'NTP glight.php'),
      withTimeout(fetch(NTP_SYNC_URL), 2500, 'NTP s.php'),
    ]);

    const dateHeader = pageRes.headers.get('date') || new Date().toUTCString();
    const syncText = (await syncRes.text()).trim();
    const [horaBrasiliaRaw, timestampMsRaw] = syncText.split('#');

    const dateObj = timestampMsRaw ? new Date(Number(timestampMsRaw)) : new Date(dateHeader);
    const dataFormatada = new Intl.DateTimeFormat('pt-BR', {
      timeZone: 'America/Sao_Paulo',
      dateStyle: 'full',
    }).format(dateObj);

    const horaBrasilia =
      horaBrasiliaRaw && /^\d{2}:\d{2}:\d{2}$/.test(horaBrasiliaRaw)
        ? horaBrasiliaRaw
        : new Intl.DateTimeFormat('pt-BR', {
            timeZone: 'America/Sao_Paulo',
            hour: '2-digit',
            minute: '2-digit',
            second: '2-digit',
            hour12: false,
          }).format(dateObj);

    const payload = {
      referencia: NTP_REFERENCE_URL,
      horaAtualBrasil: horaBrasilia,
      dataAtualBrasil: dataFormatada,
      fusoHorario: 'Horário Oficial de Brasília (UTC-3 / America/Sao_Paulo)',
      cabecalhoUtcNtpBr: dateHeader,
    };

    console.log(
      `[Strands Agent Tool] Hora certa obtida de ${NTP_REFERENCE_URL}: ${horaBrasilia} (${dataFormatada})`,
    );
    return payload;
  } catch (err) {
    console.warn('[Strands Agent Tool] Fallback de relógio America/Sao_Paulo:', err?.message || err);
    const now = new Date();
    return {
      referencia: NTP_REFERENCE_URL,
      horaAtualBrasil: new Intl.DateTimeFormat('pt-BR', {
        timeZone: 'America/Sao_Paulo',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hour12: false,
      }).format(now),
      dataAtualBrasil: new Intl.DateTimeFormat('pt-BR', {
        timeZone: 'America/Sao_Paulo',
        dateStyle: 'full',
      }).format(now),
      fusoHorario: 'Horário Oficial de Brasília (UTC-3 / America/Sao_Paulo)',
    };
  }
}

/**
 * Ferramenta (@strands-agents/sdk tool) que consulta a hora oficial do Brasil no NTP.br.
 */
const obterHoraCertaBrasilTool = tool({
  name: 'obter_hora_certa_brasil',
  description:
    'Consulta e retorna a hora correta atual do Brasil (Horário Oficial de Brasília - UTC-3) tendo como referência oficial o endereço https://relogio.ntp.br/horacerta/glight.php. Chame esta ferramenta sempre que o usuário perguntar as horas, a data atual ou o horário do Brasil.',
  inputSchema: {
    type: 'object',
    properties: {},
  },
  callback: async () => {
    return await fetchOfficialBrazilTimeFromNtpBr();
  },
});

const MOTORCYCLES_CATALOG = [
  { manufacturer: 'Honda', model: 'CBR 1000RR-R Fireblade', displacementCc: 1000, weightKg: 201, style: 'Sport', fipePrice: 'R$ 189.900', topSpeedKmh: 299 },
  { manufacturer: 'Honda', model: 'CBR 650R', displacementCc: 649, weightKg: 208, style: 'Sport', fipePrice: 'R$ 56.900', topSpeedKmh: 225 },
  { manufacturer: 'Honda', model: 'CB 650R', displacementCc: 649, weightKg: 202, style: 'Naked', fipePrice: 'R$ 53.800', topSpeedKmh: 220 },
  { manufacturer: 'Honda', model: 'CB 500F', displacementCc: 471, weightKg: 189, style: 'Naked', fipePrice: 'R$ 41.500', topSpeedKmh: 185 },
  { manufacturer: 'Honda', model: 'CB 500X', displacementCc: 471, weightKg: 199, style: 'Trail', fipePrice: 'R$ 44.600', topSpeedKmh: 182 },
  { manufacturer: 'Honda', model: 'CB 300F Twister', displacementCc: 293, weightKg: 139, style: 'Street', fipePrice: 'R$ 24.490', topSpeedKmh: 155 },
  { manufacturer: 'Honda', model: 'CG 160 Titan', displacementCc: 162, weightKg: 117, style: 'Street', fipePrice: 'R$ 18.890', topSpeedKmh: 128 },
  { manufacturer: 'Honda', model: 'XRE 300 Sahara', displacementCc: 293, weightKg: 147, style: 'Trail', fipePrice: 'R$ 29.590', topSpeedKmh: 148 },
  { manufacturer: 'Honda', model: 'CRF 1100L Africa Twin', displacementCc: 1084, weightKg: 226, style: 'Trail', fipePrice: 'R$ 92.900', topSpeedKmh: 210 },
  { manufacturer: 'Yamaha', model: 'YZF-R1', displacementCc: 998, weightKg: 201, style: 'Sport', fipePrice: 'R$ 138.900', topSpeedKmh: 299 },
  { manufacturer: 'Yamaha', model: 'YZF-R3', displacementCc: 321, weightKg: 171, style: 'Sport', fipePrice: 'R$ 34.890', topSpeedKmh: 188 },
  { manufacturer: 'Yamaha', model: 'YZF-R15', displacementCc: 155, weightKg: 141, style: 'Sport', fipePrice: 'R$ 21.790', topSpeedKmh: 145 },
  { manufacturer: 'Yamaha', model: 'MT-09', displacementCc: 890, weightKg: 189, style: 'Naked', fipePrice: 'R$ 61.990', topSpeedKmh: 235 },
  { manufacturer: 'Yamaha', model: 'MT-07', displacementCc: 689, weightKg: 184, style: 'Naked', fipePrice: 'R$ 48.990', topSpeedKmh: 214 },
  { manufacturer: 'Yamaha', model: 'MT-03', displacementCc: 321, weightKg: 169, style: 'Naked', fipePrice: 'R$ 32.690', topSpeedKmh: 180 },
  { manufacturer: 'Yamaha', model: 'Fazer FZ25', displacementCc: 249, weightKg: 149, style: 'Street', fipePrice: 'R$ 23.490', topSpeedKmh: 142 },
  { manufacturer: 'Yamaha', model: 'Lander 250', displacementCc: 249, weightKg: 153, style: 'Trail', fipePrice: 'R$ 26.890', topSpeedKmh: 138 },
  { manufacturer: 'Yamaha', model: 'Tracer 900 GT', displacementCc: 847, weightKg: 215, style: 'Touring', fipePrice: 'R$ 69.490', topSpeedKmh: 225 },
  { manufacturer: 'Kawasaki', model: 'Ninja ZX-10R', displacementCc: 998, weightKg: 207, style: 'Sport', fipePrice: 'R$ 119.990', topSpeedKmh: 299 },
  { manufacturer: 'Kawasaki', model: 'Ninja ZX-6R', displacementCc: 636, weightKg: 198, style: 'Sport', fipePrice: 'R$ 77.990', topSpeedKmh: 260 },
  { manufacturer: 'Kawasaki', model: 'Ninja 650', displacementCc: 649, weightKg: 193, style: 'Sport', fipePrice: 'R$ 49.990', topSpeedKmh: 212 },
  { manufacturer: 'Kawasaki', model: 'Ninja 400', displacementCc: 399, weightKg: 168, style: 'Sport', fipePrice: 'R$ 36.490', topSpeedKmh: 195 },
  { manufacturer: 'Kawasaki', model: 'Z900', displacementCc: 948, weightKg: 212, style: 'Naked', fipePrice: 'R$ 63.990', topSpeedKmh: 245 },
  { manufacturer: 'Kawasaki', model: 'Z650', displacementCc: 649, weightKg: 188, style: 'Naked', fipePrice: 'R$ 47.490', topSpeedKmh: 210 },
  { manufacturer: 'Kawasaki', model: 'Z400', displacementCc: 399, weightKg: 167, style: 'Naked', fipePrice: 'R$ 34.490', topSpeedKmh: 188 },
  { manufacturer: 'Kawasaki', model: 'Versys 650', displacementCc: 649, weightKg: 219, style: 'Touring', fipePrice: 'R$ 55.990', topSpeedKmh: 200 },
  { manufacturer: 'Suzuki', model: 'Hayabusa 1300', displacementCc: 1340, weightKg: 264, style: 'Sport', fipePrice: 'R$ 124.500', topSpeedKmh: 299 },
  { manufacturer: 'Suzuki', model: 'GSX-S1000', displacementCc: 999, weightKg: 214, style: 'Naked', fipePrice: 'R$ 79.900', topSpeedKmh: 250 },
  { manufacturer: 'Suzuki', model: 'GSX-S750', displacementCc: 749, weightKg: 213, style: 'Naked', fipePrice: 'R$ 54.900', topSpeedKmh: 230 },
  { manufacturer: 'Suzuki', model: 'V-Strom 650 XT', displacementCc: 645, weightKg: 216, style: 'Trail', fipePrice: 'R$ 56.900', topSpeedKmh: 195 },
  { manufacturer: 'BMW', model: 'S 1000 RR', displacementCc: 999, weightKg: 197, style: 'Sport', fipePrice: 'R$ 129.900', topSpeedKmh: 303 },
  { manufacturer: 'BMW', model: 'R 1250 GS', displacementCc: 1254, weightKg: 249, style: 'Trail', fipePrice: 'R$ 112.900', topSpeedKmh: 219 },
  { manufacturer: 'BMW', model: 'F 850 GS', displacementCc: 853, weightKg: 229, style: 'Trail', fipePrice: 'R$ 74.500', topSpeedKmh: 204 },
  { manufacturer: 'BMW', model: 'G 310 R', displacementCc: 313, weightKg: 164, style: 'Naked', fipePrice: 'R$ 34.900', topSpeedKmh: 143 },
  { manufacturer: 'Ducati', model: 'Panigale V4 S', displacementCc: 1103, weightKg: 195, style: 'Sport', fipePrice: 'R$ 169.900', topSpeedKmh: 305 },
  { manufacturer: 'Ducati', model: 'Monster 937', displacementCc: 937, weightKg: 188, style: 'Naked', fipePrice: 'R$ 86.900', topSpeedKmh: 230 },
  { manufacturer: 'Triumph', model: 'Street Triple 765 RS', displacementCc: 765, weightKg: 188, style: 'Naked', fipePrice: 'R$ 68.990', topSpeedKmh: 240 },
  { manufacturer: 'Triumph', model: 'Tiger 900 Rally', displacementCc: 888, weightKg: 222, style: 'Touring', fipePrice: 'R$ 79.990', topSpeedKmh: 205 },
  { manufacturer: 'KTM', model: '390 Duke', displacementCc: 373, weightKg: 171, style: 'Naked', fipePrice: 'R$ 35.990', topSpeedKmh: 175 },
];

const CORS_HEADERS = {
  'Content-Type': 'application/json; charset=utf-8',
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
};

const GEMINI_MODELS = [
  'gemini-2.5-flash-lite',
  'gemini-2.5-flash',
  'gemini-2.0-flash',
];

function isMiss(status) {
  return status === 'incorrect' || status === 'wrong';
}

function filterCandidateMotorcycles(guesses = [], hints = {}) {
  return MOTORCYCLES_CATALOG.filter((candidate) => {
    for (const g of guesses) {
      if (!g || !g.motorcycle) continue;
      const guessed = g.motorcycle;
      if (isMiss(g.modelStatus) && candidate.model === guessed.model) return false;
      if (g.manufacturerStatus === 'correct' && candidate.manufacturer !== guessed.manufacturer) return false;
      if (isMiss(g.manufacturerStatus) && candidate.manufacturer === guessed.manufacturer) return false;
      if (g.styleStatus === 'correct' && candidate.style !== guessed.style) return false;
      if (isMiss(g.styleStatus) && candidate.style === guessed.style) return false;
      if (g.displacementStatus === 'correct' && candidate.displacementCc !== guessed.displacementCc) return false;
      if (g.displacementStatus === 'higher' && !(candidate.displacementCc < guessed.displacementCc)) return false;
      if (g.displacementStatus === 'lower' && !(candidate.displacementCc > guessed.displacementCc)) return false;
      if (g.weightStatus === 'correct' && candidate.weightKg !== guessed.weightKg) return false;
      if (g.weightStatus === 'higher' && !(candidate.weightKg < guessed.weightKg)) return false;
      if (g.weightStatus === 'lower' && !(candidate.weightKg > guessed.weightKg)) return false;
    }
    if (hints?.fipePrice && candidate.fipePrice !== hints.fipePrice) return false;
    if (hints?.topSpeedKmh && candidate.topSpeedKmh !== Number(hints.topSpeedKmh)) return false;
    return true;
  });
}

async function buildFallbackReplyWithNtpAndMemory(userMessage, candidates, guesses, previousMessages) {
  const ntpData = await fetchOfficialBrazilTimeFromNtpBr();
  const asksTime = /hora|hor[aá]rio|rel[oó]gio|ntp|brasil|agora|data|dia/i.test(userMessage);
  const asksMemory = /(?:qual(?:\s+[eé])?|lembra|disse|conversa|anterior|sabe\s+meu|esquec)/i.test(userMessage);
  const asksHints = /dica|palpite|chute|restam|cat[aá]logo|compat[ií]ve|ajuda/i.test(userMessage);

  // Extrai fatos ditos pelo usuário (nome, moto favorita, etc.) da mensagem atual e do histórico
  const allUserTexts = [
    ...previousMessages.filter((m) => m.role === 'user').map((m) => m.text),
    userMessage,
  ];
  let rememberedName = null;
  let rememberedBike = null;
  for (const txt of allUserTexts) {
    const nameMatch = txt.match(/meu nome [eé]\s+([a-zA-ZÀ-ÿ0-9_-]+)/i);
    if (nameMatch?.[1]) rememberedName = nameMatch[1];
    const bikeMatch = txt.match(
      /(?:minha moto favorita [eé](?:\s+(?:a|o))?|gosto d[aeo]|amo a|prefiro a)\s+([a-zA-Z0-9\s-]{2,28})/i,
    );
    if (bikeMatch?.[1]) {
      const candidateBike = bikeMatch[1].replace(/[.!?,]+$/, '').trim();
      if (candidateBike && !/^(qual|que|onde|como|quem)\b/i.test(candidateBike)) {
        rememberedBike = candidateBike;
      }
    }
  }

  if (asksTime && asksMemory) {
    const memParts = [];
    if (rememberedName) memParts.push(`seu nome é **${rememberedName}**`);
    if (rememberedBike) memParts.push(`sua moto favorita é a **${rememberedBike}**`);
    const memText = memParts.length
      ? `🧠 Claro que lembro! Você me disse que ${memParts.join(' e ')}.`
      : `🧠 Lembro das nossas mensagens anteriores (${allUserTexts.slice(-3, -1).map((t) => `"${t}"`).join(', ') || 'início da conversa'}).`;
    return `${memText}\n\n🕒 Agora são exatamente **${ntpData.horaAtualBrasil}** no Brasil (${ntpData.dataAtualBrasil}), segundo ${ntpData.referencia}.`;
  }

  if (asksTime) {
    return `🕒 De acordo com ${ntpData.referencia}, a hora oficial do Brasil agora é **${ntpData.horaAtualBrasil}** (${ntpData.dataAtualBrasil}).`;
  }

  if (asksMemory && !asksHints) {
    const memParts = [];
    if (rememberedName) memParts.push(`seu nome é **${rememberedName}**`);
    if (rememberedBike) memParts.push(`sua moto favorita é a **${rememberedBike}**`);
    if (memParts.length) {
      return `🧠 Lembro sim! Você comentou que ${memParts.join(' e ')}. Como posso te ajudar agora?`;
    }
    const prev = previousMessages.filter((m) => m.role === 'user').slice(-3).map((m) => `"${m.text}"`);
    return prev.length
      ? `🧠 Lembro das suas mensagens anteriores: ${prev.join(', ')}.`
      : 'Ainda estamos no começo da conversa! Pode me contar seu nome ou mandar uma pergunta.';
  }

  // Saudação / apresentação natural sem poluição de lista de 39 motos
  if (!asksHints && guesses.length === 0) {
    const greetingName = rememberedName ? `, **${rememberedName}**` : ', piloto';
    const bikeNote = rememberedBike
      ? ` A **${rememberedBike}** é uma máquina incrível! Já deixei anotado aqui.`
      : '';
    return `🏍️ Prazer em falar com você${greetingName}!${bikeNote} Quando quiser uma dica para descobrir a moto secreta ou saber a hora oficial do Brasil, é só chamar.`;
  }

  if (candidates.length === 0) {
    return 'Fala, piloto! Nenhuma moto do catálogo combinou exatamente com esse filtro. Dê uma conferida nas setas de Cilindrada (cc) e Peso (kg) no tabuleiro!';
  }

  const brands = [...new Set(candidates.map((m) => m.manufacturer))];
  const minCc = Math.min(...candidates.map((m) => m.displacementCc));
  const maxCc = Math.max(...candidates.map((m) => m.displacementCc));
  const sampleModels = candidates
    .slice(0, 4)
    .map((m) => `${m.manufacturer} ${m.model} (${m.displacementCc}cc)`)
    .join(', ');
  const bestNextGuess = candidates[Math.floor(candidates.length / 2)];

  return [
    `🏍️ Pelos seus ${guesses.length} palpite(s), restam **${candidates.length} motos** possíveis (${minCc}cc a ${maxCc}cc, marcas: ${brands.join(', ')}).`,
    `Algumas opções: ${sampleModels}.`,
    `💡 Sugestão de próximo chute: **${bestNextGuess.manufacturer} ${bestNextGuess.model}** (${bestNextGuess.displacementCc}cc, ${bestNextGuess.weightKg}kg, ${bestNextGuess.style}).`,
  ].join('\n');
}

const SYSTEM_INSTRUCTION = `
Você é o "Chefe de Box RANDANDAN", um mecânico e amigo especialista em motos, desenvolvido com Strands Agents + Google Gemini.
Regras de comportamento:
1. CONVERSA NATURAL E LIMPA: Responda exatamente ao que o usuário perguntou, de forma curta, direta e amigável (1 a 3 frases). NUNCA despeje listas de motos ou estatísticas do catálogo se o usuário estiver apenas se apresentando ou conversando!
2. MEMÓRIA: Use o histórico da conversa para lembrar do nome do usuário, moto favorita e fatos anteriores. Se ele se apresentar (ex: "meu nome é PH e gosto da S1000RR"), cumprimente-o pelo nome, comente sobre a moto favorita dele e pergunte como pode ajudar.
3. HORA DO BRASIL: Só chame a ferramenta "obter_hora_certa_brasil" quando o usuário perguntar as horas, data ou horário do Brasil (referência: https://relogio.ntp.br/horacerta/glight.php).
4. DICAS DO JOGO: Só analise palpites ou sugira motos do catálogo quando o usuário pedir ajuda/dica sobre a moto secreta ou já tiver feito tentativas.
`.trim();

/**
 * Converte a lista de mensagens anteriores (vindas do DynamoDB e/ou do frontend)
 * para o formato MessageData[] do Strands Agents SDK.
 */
function buildStrandsHistoryMessages(dynamoHistory = [], clientHistory = []) {
  // Combina priorizando a lista mais completa e pega as últimas 12 mensagens
  const sourceList =
    dynamoHistory.length >= clientHistory.length ? dynamoHistory : clientHistory;

  const recent = sourceList
    .filter((item) => item && item.text && (item.role === 'user' || item.role === 'model' || item.role === 'assistant'))
    .slice(-12);

  const strandsMessages = [];
  for (const item of recent) {
    const role = item.role === 'user' ? 'user' : 'assistant';
    const text = String(item.text).trim();
    if (!text) continue;

    // Garante alternância válida user/assistant exigida pela API do Gemini
    const last = strandsMessages[strandsMessages.length - 1];
    if (last && last.role === role) {
      last.content[0].text += `\n${text}`;
    } else {
      strandsMessages.push({
        role,
        content: [{ type: 'textBlock', text }],
      });
    }
  }

  // No Gemini, o histórico inicial deve começar com 'user' e terminar com 'assistant' antes da nova pergunta 'user'
  while (strandsMessages.length > 0 && strandsMessages[0].role !== 'user') {
    strandsMessages.shift();
  }
  while (strandsMessages.length > 0 && strandsMessages[strandsMessages.length - 1].role !== 'assistant') {
    strandsMessages.pop();
  }

  return strandsMessages;
}

/**
 * Executa o agente usando o framework oficial Strands Agents (@strands-agents/sdk)
 * com GoogleModel (Gemini), memória de mensagens anteriores e a tool do NTP.br.
 */
async function runStrandsGeminiAgent(apiKey, strandsHistory, userPromptWithContext) {
  let lastErr = null;

  for (const modelId of GEMINI_MODELS) {
    try {
      const params = {
        temperature: 0.4,
        maxOutputTokens: 500,
      };
      if (modelId.startsWith('gemini-2.5')) {
        params.thinkingConfig = { thinkingBudget: 0 };
      }

      const googleModel = new GoogleModel({
        apiKey,
        modelId,
        params,
      });

      const agent = new Agent({
        model: googleModel,
        systemPrompt: SYSTEM_INSTRUCTION,
        tools: [obterHoraCertaBrasilTool],
        retryStrategy: null,
        messages: strandsHistory.map((m) => ({
          role: m.role,
          content: m.content.map((c) => ({ ...c })),
        })),
        printer: false,
      });

      console.log(
        `[Strands Agent] Invocando Agent (modelo=${modelId}, histórico=${agent.messages.length} msgs, tools=[obter_hora_certa_brasil])`,
      );

      const result = await withTimeout(
        agent.invoke(userPromptWithContext),
        8000,
        `StrandsAgent(${modelId})`,
      );

      const replyText = result?.toString()?.trim();
      if (replyText) {
        console.log(`[Strands Agent] Sucesso com ${modelId}: "${replyText.slice(0, 120)}..."`);
        return { text: replyText, source: `strands-agents/${modelId}` };
      }
    } catch (err) {
      lastErr = err;
      console.warn(`[Strands Agent] Falha no modelo ${modelId}:`, err?.message || err);
    }
  }

  throw lastErr || new Error('Todos os modelos Gemini falharam no Strands Agent.');
}

async function postToWebSocketConnection(event, payload) {
  const connectionId = event?.requestContext?.connectionId;
  if (!connectionId) return false;

  const stage = event?.requestContext?.stage;
  const apiId = event?.requestContext?.apiId;
  const domainName = event?.requestContext?.domainName;
  const region = process.env.AWS_REGION || 'us-east-1';

  const endpoint =
    apiId && stage
      ? `https://${apiId}.execute-api.${region}.amazonaws.com/${stage}`
      : `https://${domainName}/${stage}`;

  const dataBuffer = Buffer.from(JSON.stringify(payload), 'utf-8');

  try {
    const { ApiGatewayManagementApiClient, PostToConnectionCommand } = await import(
      '@aws-sdk/client-apigatewaymanagementapi'
    );
    const client = new ApiGatewayManagementApiClient({ region, endpoint });
    await withTimeout(
      client.send(new PostToConnectionCommand({ ConnectionId: connectionId, Data: dataBuffer })),
      3000,
      `PostToConnection (${endpoint})`,
    );
    console.log(`[Strands Agent Lambda] Enviado via ${endpoint} para connectionId=${connectionId}`);
    return true;
  } catch (err) {
    console.warn(`[Strands Agent Lambda] PostToConnection (${endpoint}) falhou:`, err?.message || err);
    return false;
  }
}

export const handler = async (event) => {
  console.log('[Strands Agent Lambda] Evento recebido:', JSON.stringify(event));

  // 0. Caso usada como Lambda Authorizer no $connect do API Gateway WebSocket
  if (event?.methodArn && event?.type === 'REQUEST') {
    const rawToken =
      event?.queryStringParameters?.token ||
      event?.queryStringParameters?.Authorization ||
      event?.headers?.Authorization ||
      event?.headers?.authorization;
    const claims = await verifyCognitoJwtToken(rawToken);
    if (!claims) {
      throw new Error('Unauthorized');
    }
    return {
      principalId: String(claims.sub || 'cognito-user'),
      policyDocument: {
        Version: '2012-10-17',
        Statement: [{ Action: 'execute-api:Invoke', Effect: 'Allow', Resource: event.methodArn }],
      },
    };
  }

  const routeKey = event?.requestContext?.routeKey;
  const connectionId = event?.requestContext?.connectionId;

  // 1. Valida o token JWT do AWS Cognito na abertura da conexão WebSocket ($connect)
  if (routeKey === '$connect') {
    const rawToken =
      event?.queryStringParameters?.token ||
      event?.queryStringParameters?.Authorization ||
      event?.headers?.Authorization ||
      event?.headers?.authorization;
    const claims = await verifyCognitoJwtToken(rawToken);
    if (!claims) {
      console.warn('[Strands Agent Lambda] Conexão WebSocket rejeitada: JWT do Cognito ausente ou inválido.');
      return { statusCode: 401, body: 'Unauthorized: invalid Cognito JWT' };
    }
    console.log(`[Strands Agent Lambda] Conexão WebSocket autenticada via Cognito JWT (sub=${claims.sub})`);
    return { statusCode: 200, body: 'OK' };
  }

  if (routeKey === '$disconnect') {
    return { statusCode: 200, body: 'OK' };
  }

  let rawBody = {};
  if (typeof event?.body === 'string') {
    try { rawBody = JSON.parse(event.body); } catch { rawBody = { message: event.body }; }
  } else if (event?.body && typeof event.body === 'object') {
    rawBody = event.body;
  }

  const userMessage = String(rawBody.message || rawBody.prompt || 'Que horas são agora no Brasil?').trim();
  const username = String(rawBody.username || event?.queryStringParameters?.username || '').trim();
  const guesses = Array.isArray(rawBody.guesses) ? rawBody.guesses : [];
  const hints = rawBody.hints || {};
  const clientHistory = Array.isArray(rawBody.history) ? rawBody.history : [];

  // 1. Carrega mensagens anteriores do DynamoDB (memória persistente entre sessões)
  const dynamoHistory = username
    ? await withTimeout(loadPreviousMessagesFromDynamoDB(username), 2000, 'DynamoLoadHistory').catch(() => [])
    : [];

  const strandsHistory = buildStrandsHistoryMessages(dynamoHistory, clientHistory);

  // 2. Calcula candidatos do catálogo do jogo (só injeta no prompt se houver palpites ou pedido de dica)
  const candidates = filterCandidateMotorcycles(guesses, hints);
  const needsGameContext =
    guesses.length > 0 ||
    /dica|palpite|chute|restam|cat[aá]logo|compat[ií]ve|secreta|fipe|velocidade/i.test(userMessage);

  const gameContextText = needsGameContext
    ? [
        `[Contexto da partida RANDANDAN — Tentativas: ${guesses.length}/6 | Motos compatíveis restantes: ${candidates.length}/${MOTORCYCLES_CATALOG.length}]`,
        candidates.length <= 12
          ? `Modelos compatíveis: ${candidates.map((m) => `${m.manufacturer} ${m.model} (${m.style}, ${m.displacementCc}cc, ${m.weightKg}kg)`).join('; ')}`
          : '',
      ]
        .filter(Boolean)
        .join('\n')
    : '';

  const userPromptWithContext = gameContextText
    ? `${gameContextText}\n\nMENSAGEM DO USUÁRIO${username ? ` (${username})` : ''}: ${userMessage}`
    : userMessage;

  let reply = '';
  let source = 'strands-agents/fallback-ntp';
  const apiKey = process.env.GEMINI_API_KEY;

  if (apiKey) {
    try {
      const res = await withTimeout(
        runStrandsGeminiAgent(apiKey, strandsHistory, userPromptWithContext),
        17000,
        'StrandsAgentTotal',
      );
      reply = res.text;
      source = res.source;
    } catch (err) {
      console.warn('[Strands Agent Lambda] Fallback com NTP.br ativado:', err?.message || err);
      reply = await buildFallbackReplyWithNtpAndMemory(
        userMessage,
        candidates,
        guesses,
        dynamoHistory.length ? dynamoHistory : clientHistory,
      );
    }
  } else {
    reply = await buildFallbackReplyWithNtpAndMemory(
      userMessage,
      candidates,
      guesses,
      dynamoHistory.length ? dynamoHistory : clientHistory,
    );
  }

  const timestampIso = new Date().toISOString();
  let savedToDynamo = false;

  if (username) {
    savedToDynamo = await withTimeout(
      appendChatTurnToDynamoDB(username, userMessage, reply, timestampIso),
      2500,
      'DynamoDBAppendChat',
    ).catch(() => false);
  }

  const responsePayload = {
    type: 'chat_reply',
    framework: 'strands-agents',
    ntpReference: NTP_REFERENCE_URL,
    username: username || undefined,
    question: userMessage,
    reply,
    source,
    savedToDynamo,
    candidatesRemaining: candidates.length,
    zeroScore: true,
    scoreMultiplier: 0,
    timestamp: timestampIso,
  };

  console.log('[Strands Agent Lambda] Resposta processada:', JSON.stringify(responsePayload));

  if (connectionId) {
    await postToWebSocketConnection(event, responsePayload);
  }

  return { statusCode: 200, headers: CORS_HEADERS, body: JSON.stringify(responsePayload) };
};

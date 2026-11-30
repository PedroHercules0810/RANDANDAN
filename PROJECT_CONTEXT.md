# CONTEXTO COMPLETO DO PROJETO — RANDANDAN

> **Como usar este arquivo**: Envie ou anexe este arquivo (`PROJECT_CONTEXT.md`) no início de qualquer conversa com um assistente/agente de IA ao trocar de computador ou sistema. Ele contém toda a arquitetura, credenciais públicas de configuração, rotas da AWS, regras de negócio e histórico de implementações do projeto **RANDANDAN**.

---

## 1. Visão Geral do Projeto

**RANDANDAN** é uma aplicação web interativa (inspirada em jogos de adivinhação diária como *Wordle/Termo*, porém focada em motocicletas comercializadas no Brasil) desenvolvida como projeto prático de Desenvolvimento Web com integração completa na nuvem **AWS** e **Google Gemini / Strands Agents**.

- **Stack Frontend**: Angular 21 (Standalone Components, Angular Signals, Vitest, TypeScript estrito), CSS customizado baseado em tokens de design e princípios de UI/UX (*designer-skills*).
- **Hospedagem Frontend (CI/CD)**: AWS Amplify conectado ao repositório GitHub (branch `main`), com domínio customizado no Route 53.
- **Autenticação**: Amazon Cognito (User Pool nativo com confirmação por e-mail + Login Social federado via **Google OAuth 2.0 / PKCE** no Hosted UI).
- **Backend Serverless (AWS)**:
  - **API 1 — Amazon API Gateway (WebSocket API)** + **AWS Lambda (`lambda/gemini-chat`)**: Chatbot em tempo real (*"Chefe de Box RANDANDAN"*) construído com o framework **Strands Agents (`@strands-agents/sdk`)** + **Google Gemini (`@strands-agents/sdk/models/google`)**, com memória de mensagens anteriores e ferramenta (`tool`) que consulta a Hora Legal Brasileira em tempo real no **NTP.br (`https://relogio.ntp.br/horacerta/glight.php`)**.
  - **API 2 — Amazon API Gateway (HTTP API)** + **AWS Lambda (`lambda/profile-image`)**: Rota `/profile` (`GET` e `POST`) protegida por **JWT Authorizer do Cognito**, responsável pelo upload exclusivo de imagens de perfil no **Amazon S3** (bucket `profile`) e pela persistência no **Amazon DynamoDB** (chave principal = nome do usuário, guardando o link S3 da imagem, a lista de mensagens com o agente de IA, equipe escolhida, histórico de pontuações e Ranking Global entre computadores).

---

## 2. Mapa da Infraestrutura AWS & URLs Ativas

| Serviço AWS | Identificador / Endpoint Configurado | Observações |
| :--- | :--- | :--- |
| **Site em Produção (Amplify / Route 53)** | `https://www.pedrohercules.dengoso.web.ufersa.dev.br` e `https://pedrohercules.dengoso.web.ufersa.dev.br` | SPA Angular com fallback de rotas estáticas gerado no pós-build (`scripts/postbuild-spa.mjs`). |
| **Cognito User Pool ID** | `us-east-1_BlTSoVg3o` | Região `us-east-1`. Atenção: após o `B` maiúsculo é a letra `l` (ele minúsculo). |
| **Cognito App Client ID** | `70tt8vqjs25aecfgs9ncvsedcs` | App Client público (SPA, sem client secret) com suporte a Google OAuth e Cognito User Pool. |
| **Cognito Hosted UI Domain** | `us-east-1bltsovg3o.auth.us-east-1.amazoncognito.com` | Usado pelo `signInWithRedirect({ provider: 'Google' })`. |
| **Cognito JWT Issuer URL** | `https://cognito-idp.us-east-1.amazonaws.com/us-east-1_BlTSoVg3o` | Usado no JWT Authorizer da HTTP API (`Audience`: `70tt8vqjs25aecfgs9ncvsedcs`). |
| **API Gateway 1 (WebSocket API — Chat IA)** | `wss://chat.pedrohercules.dengoso.web.ufersa.dev.br` *(com fallback para `wss://api.pedrohercules.dengoso.web.ufersa.dev.br`)* | Domínio customizado `chat.SEUNOME.NOMEGRUPO.web.ufersa.dev.br` mapeado para a WebSocket API. Rota principal: `$default` autenticada com token JWT do AWS Cognito. |
| **API Gateway 2 (HTTP API — Persistência `/profile`)** | `https://api.pedrohercules.dengoso.web.ufersa.dev.br/profile` *(com fallback para `https://gaff3pwpe0.execute-api.us-east-1.amazonaws.com/profile`)* | Domínio customizado `api.SEUNOME.NOMEGRUPO.web.ufersa.dev.br` mapeado para a HTTP API (Stage `$default`). Rotas `GET /profile` e `POST /profile` protegidas por JWT Authorizer. |
| **Amazon S3 (Bucket de Imagens)** | `profile` *(ou auto-descoberto via `ListBucketsCommand`)* | Armazena exclusivamente imagens de perfil validadas por MIME e Magic Bytes em `profiles/<slug_usuario>/avatar.<ext>`. |
| **Amazon DynamoDB (Tabela de Usuários)** | Auto-descoberta via `ListTablesCommand` + `DescribeTableCommand` *(ou `DYNAMODB_TABLE_NAME`)* | **Chave Principal (Partition Key)**: Nome do usuário (`user.displayName`). Guarda `s3Url`, `messages` (lista de chat IA), `scores`, `totalPoints`, `teamId` e `teamName`. |
| **IAM Execution Role das Lambdas** | `LabRole` (AWS Academy) | Já possui permissões para S3, DynamoDB, CloudWatch Logs e `execute-api:ManageConnections`. Timeout das Lambdas configurado para `15s`–`30s`. |

---

## 3. Estrutura de Diretórios do Repositório

O código-fonte da aplicação fica dentro de `RANDANDAN/` (repositório git principal):

```text
RANDANDAN/
├── amplify.yml                        # Pipeline de build da AWS Amplify
├── angular.json                       # Configuração do Angular CLI (orçamento de CSS de componente: 4kB warn / 8kB error)
├── package.json                       # Scripts npm (start, build, test, generate:env, postbuild:spa)
├── .env                               # Variáveis de ambiente locais / defaults de build
├── PROJECT_CONTEXT.md                 # Este documento de contexto completo
├── scripts/
│   ├── generate-env.mjs               # Gera src/environments/environment.ts antes do build
│   └── postbuild-spa.mjs              # Copia index.html para subpastas de rotas (login, cadastro, perfil, etc.) evitando 404 no Amplify
├── lambda/
│   ├── gemini-chat/                   # Função AWS Lambda do Chatbot WebSocket ($default)
│   │   ├── index.mjs                  # Agente Strands Agents (@strands-agents/sdk) + Gemini + NTP.br + DynamoDB
│   │   ├── package.json               # Dependências: @strands-agents/sdk, @google/genai
│   │   └── function.zip               # Pacote otimizado (~6.9 MB) pronto para upload direto na AWS Lambda
│   └── profile-image/                 # Função AWS Lambda da rota HTTP /profile (GET e POST)
│       ├── index.mjs                  # Upload/leitura S3 + persistência e Ranking Global no DynamoDB (zero deps externas)
│       └── package.json
└── src/
    ├── main.ts                        # Bootstrap Angular + import 'aws-amplify/auth/enable-oauth-listener'
    ├── styles.css                     # Design system global + estilos da Arena, Chat IA e Perfil
    ├── environments/
    │   └── environment.ts             # Gerado automaticamente por scripts/generate-env.mjs
    └── app/
        ├── app.routes.ts              # Rotas lazy-loaded: /, /login, /cadastro, /perfil (authGuard), /equipe (authGuard), /funcionalidades, /como-jogar
        ├── components/
        │   ├── navbar/                # Barra de navegação com miniatura circular da foto de perfil do S3
        │   └── footer/                # Rodapé institucional
        ├── core/
        │   ├── config/
        │   │   └── amplify.config.ts  # Configuração do Amplify.configure() com suporte dinâmico de origin para OAuth
        │   ├── data/
        │   │   └── motorcycles.data.ts# Catálogo curado com 39 motocicletas vendidas no Brasil (8 marcas, 5 estilos)
        │   ├── guards/
        │   │   └── auth.guard.ts      # Protege /perfil e /equipe aguardando authService.ensureInitialized()
        │   ├── models/
        │   │   ├── auth-state.model.ts
        │   │   ├── motorcycle.model.ts
        │   │   ├── score.model.ts
        │   │   ├── team.model.ts
        │   │   └── user.model.ts
        │   └── services/
        │       ├── auth.service.ts          # Login Cognito + Google OAuth, Hub listener e geração de tokens JWT (getAccessToken / getJwtToken)
        │       ├── motorcycle.service.ts    # Busca autocomplete, sorteio diário determinístico (America/Sao_Paulo) e timer meia-noite BRT
        │       ├── game.service.ts          # Motor completo do jogo (Modos Diário/Infinito, 6 tentativas, dicas FIPE/Top Speed, pontuação, regra de zerar pontos com IA e Rankings)
        │       ├── gemini-chat.service.ts   # Cliente WebSocket autenticado com Cognito, envio para rota $default e sincronização de histórico com DynamoDB
        │       ├── profile-image.service.ts # Cliente fetch (GET/POST /profile com Bearer JWT) para foto no S3, mensagens da IA e Ranking Global no DynamoDB
        │       ├── score.service.ts         # Histórico de pontuações sincronizado entre localStorage e DynamoDB
        │       └── team.service.ts          # Escolha de equipe (8 montadoras) sincronizada entre localStorage e DynamoDB
        └── pages/
            ├── home/                  # Arena principal em 2 colunas (Tabuleiro + Busca à esquerda; Dicas + Chat Strands/Gemini à direita; Aba de Rankings)
            ├── perfil/                # Página do piloto: Upload/Leitura de foto S3, Gaveta técnica AWS, Histórico de Partidas e Conversas com a IA (DynamoDB)
            ├── login/                 # Login e-mail/senha + botão Google OAuth
            ├── cadastro/              # Cadastro no Cognito + confirmação de código por e-mail com autoSignIn
            ├── escolha-equipe/        # Seleção de equipe representante
            ├── features/              # Página explicativa de funcionalidades
            └── how-to-play/           # Guia completo das regras e mecânicas
```

---

## 4. Detalhamento das Mecânicas e Regras de Negócio Implementadas

### 4.1. Mecânicas do Jogo de Adivinhação (`GameService` & `MotorcycleService`)
1. **Catálogo (`motorcycles.data.ts`)**:
   - Motocicletas comercializadas no Brasil distribuídas entre 8 fabricantes (`Honda`, `Yamaha`, `Kawasaki`, `Suzuki`, `BMW`, `Ducati`, `Triumph`, `KTM`) e 5 estilos (`Sport`, `Naked`, `Street`, `Trail`, `Touring`).
   - Cada moto possui: `id`, `manufacturer`, `model`, `displacementCc`, `weightKg`, `style`, `fipePrice` e `topSpeedKmh`.
2. **Modos de Jogo**:
   - **Desafio Diário (`daily`)**: seleciona deterministicamente a mesma moto secreta para todos os jogadores a cada dia no fuso `America/Sao_Paulo` (`getDailyDateKey()`), com cronômetro regressivo até a meia-noite BRT. Progresso persistido no `localStorage`.
   - **Modo Infinito (`infinite`)**: sorteia motos aleatórias continuamente para treino, contabilizando a sequência atual de vitórias (`infiniteStreak`) e o recorde (`bestInfiniteStreak`).
   - **Visitantes vs. Autenticados**: visitantes jogam livremente nos dois modos; usuários autenticados no Cognito pontuam no Ranking Oficial e podem usar o Chat de IA e foto de perfil.
3. **Comparação dos 5 Atributos (até 6 tentativas)**:
   - **Fabricante**, **Modelo** e **Estilo**: `correct` (`✓ CORRETO`, verde `#16a34a`) ou `incorrect` (`✗ ERRADO`, vermelho `#dc2626`).
   - **Cilindrada (`cc`)** e **Peso (`kg`)**:
     - `higher` (`▲ MAIOR QUE O SECRETO`, âmbar `#d97706`): indica que o valor da moto **chutada** é **maior** que o da moto secreta (logo, a moto secreta tem valor menor).
     - `lower` (`▼ MENOR QUE O SECRETO`, âmbar `#d97706`): indica que o valor da moto **chutada** é **menor** que o da moto secreta (logo, a moto secreta tem valor maior).
     - `correct` (`✓ CORRETO`, verde `#16a34a`): valores idênticos.
4. **Sistema de Pontuação e Penalidades**:
   - **Pontos por tentativa de acerto**: 1ª = `1000`, 2ª = `800`, 3ª = `600`, 4ª = `400`, 5ª = `200`, 6ª = `0`.
   - **Bônus de tempo**: `max(0, 300 - segundos_decorridos)` (até `+300 pts`).
   - **Bônus/penalidade de dicas (Tabela FIPE e Velocidade Máxima)**: 0 dicas = `+200 pts`, 1 dica = `0 pts`, 2 dicas = `-200 pts`.
   - **Regra Crítica do Chat de IA**: se o jogador enviar qualquer pergunta no Chat do Chefe de Box (IA) durante a rodada, `markAiChatUsed(mode)` é acionado e a **pontuação daquela rodada é imediatamente zerada (`totalPoints = 0`)**.

---

### 4.2. Autenticação Cognito & Correção do Google OAuth (`AuthService`)
- `src/main.ts` importa `'aws-amplify/auth/enable-oauth-listener'` no topo para garantir que o listener OAuth capture `?code=...&state=...` em rotas lazy-loaded.
- `AuthService` escuta o `Hub.listen('auth', ...)` para reagir aos eventos `signInWithRedirect`, `signedIn` e `tokenRefresh`.
- **Importante sobre escopos OAuth do Google**: logins sociais com escopos `['openid', 'email', 'profile']` geram um `AccessToken` sem o escopo `aws.cognito.signin.user.admin`. Por isso, `AuthService.loadAuthenticatedUser()` extrai `sub`, `email`, `name` e `given_name` diretamente do payload OIDC do **`idToken`** (`session.tokens.idToken.payload`), evitando o erro `NotAuthorizedException` da chamada `fetchUserAttributes()`.
- Fornece dois métodos para as APIs:
  - `getAccessToken()`: retorna `accessToken ?? idToken` para autenticar a conexão WebSocket (`wss://api.pedrohercules.dengoso.web.ufersa.dev.br?token=...`).
  - `getJwtToken()`: retorna `idToken ?? accessToken` para autenticar chamadas HTTP (`Authorization: Bearer <token>`) na rota `/profile` protegida pelo JWT Authorizer do API Gateway.

---

### 4.3. Chatbot WebSocket com Strands Agents + Google Gemini + NTP.br (`lambda/gemini-chat/index.mjs`)
- **Fluxo exigido**:
  1. Usuário autenticado no Cognito gera token de acesso.
  2. Frontend (`GeminiChatService`) abre conexão WebSocket autenticada com `wss://api.pedrohercules.dengoso.web.ufersa.dev.br?token=<TOKEN>`.
  3. Usuário envia pergunta no chat $\rightarrow$ pontuação da rodada é zerada $\rightarrow$ mensagem vai pela rota `$default` do API Gateway WebSocket para a Lambda.
  4. A Lambda executa um agente construído com o framework **Strands Agents (`@strands-agents/sdk`)** e `GoogleModel` (`@strands-agents/sdk/models/google`) usando a variável de ambiente `GEMINI_API_KEY`.
  5. **Memória de Mensagens Anteriores**: a Lambda carrega o histórico anterior do usuário salvo no **DynamoDB** (e o histórico enviado pelo cliente), converte para `MessageData[]` e inicializa `new Agent({ model, systemPrompt, tools: [obterHoraCertaBrasilTool], messages: strandsHistory })`.
  6. **Hora Correta Atual do Brasil (NTP.br)**: a ferramenta `obter_hora_certa_brasil` (criada com `tool()` do `@strands-agents/sdk`) faz requisição para a referência oficial **`https://relogio.ntp.br/horacerta/glight.php`** e seu endpoint de sincronismo **`https://relogio.ntp.br/horacerta/s.php?zone=-3`**, retornando a Hora Legal Brasileira exata (`HH:MM:SS` no Horário Oficial de Brasília - UTC-3).
  7. **Dicas sem saber a moto do dia**: o frontend nunca envia `round.target` para a Lambda; a Lambda filtra o catálogo de motos com base apenas nos chutes já feitos (`guesses`) e dicas reveladas (`hints`).
  8. **Resiliência contra limites do plano gratuito do Gemini**: tenta em sequência `gemini-2.0-flash`, `gemini-2.5-flash-lite` e `gemini-2.5-flash` com timeout curto (`7.5s`). Caso todos os modelos gratuitos do Google retornem `429`/`503`, um fallback inteligente na própria Lambda consulta o `relogio.ntp.br/horacerta/glight.php`, lê a memória de mensagens anteriores e responde com `statusCode: 200` (evitando erros `500 Internal server error` ou timeout de `29s` do API Gateway).
  9. A Lambda salva o turno de conversa na lista `messages` do usuário no **DynamoDB** e envia a resposta de volta ao cliente via `ApiGatewayManagementApiClient` (`PostToConnectionCommand`).

---

### 4.4. Upload/Leitura de Foto de Perfil no S3 + Persistência e Ranking Global no DynamoDB (`lambda/profile-image/index.mjs`)
- **Rota**: `https://gaff3pwpe0.execute-api.us-east-1.amazonaws.com/profile` (`GET`, `POST`, `OPTIONS`), protegida por `CognitoJWTAuthorizer`.
- **Validação Exclusiva de Imagem**:
  - No frontend (`ProfileImageService.validateImageFile`) e na Lambda (`detectImageMimeFromMagicBytes`), apenas arquivos de imagem reais (`PNG`, `JPEG`, `WEBP`, `GIF` até 5 MB) são aceitos, validando os *magic bytes* binários do buffer antes do `PutObjectCommand` no S3.
- **Auto-descoberta de Recursos AWS**:
  - **S3 Bucket**: lê `process.env.BUCKET_NAME` ou usa `ListBucketsCommand` para encontrar automaticamente o bucket que contenha `profile` no nome.
  - **DynamoDB Table & Partition Key**: lê `process.env.DYNAMODB_TABLE_NAME` ou usa `ListTablesCommand` + `DescribeTableCommand` para descobrir automaticamente o nome da tabela e o nome exato do atributo da `HASH` key (Chave Principal), gravando o **nome do usuário (`user.displayName`)** como chave principal.
- **Sincronização Multi-Dispositivo / Multi-Computador**:
  - `GET /profile?username=<Nome>`: garante que o usuário logado exista na tabela do DynamoDB, recupera o link `s3Url` da foto, lê os bytes da imagem no S3 (retornando Data URL em `imageUrl` para funcionar mesmo com bucket S3 privado), recupera a lista `messages` (histórico com o Agente de IA), `scores`, `teamId` e executa `ScanCommand` na tabela para retornar `rankings` (todos os jogadores reais que se logaram em qualquer computador).
  - `POST /profile`:
    - Padrão (upload via `fetch` + `POST`): salva a imagem em `s3://<bucket>/profiles/<slug>/avatar.<ext>`, gera o link `https://<bucket>.s3.us-east-1.amazonaws.com/profiles/<slug>/avatar.<ext>` e grava em `s3Url` no DynamoDB.
    - `action: 'append_messages'`: adiciona mensagens trocadas com a IA na lista `messages` do DynamoDB.
    - `action: 'save_score'`: adiciona partida vencida em `scores` e soma `totalPoints` no DynamoDB.
    - `action: 'save_team'`: salva `teamId` e `teamName` escolhidos pelo usuário no DynamoDB.

---

## 5. Convenções Técnicas Importantes para Futuras Alterações

1. **Orçamento de CSS do Angular (`angular.json`)**:
   - O Angular CLI está configurado com limite de **4 kB (warning) / 8 kB (error)** para arquivos CSS individuais de componentes (`home.css`, `perfil.css`, etc.).
   - **Regra**: mantenha os arquivos `.css` dos componentes mínimos (ex: `:host { display: block; }`) e coloque novos estilos de páginas/componentes no arquivo global [`src/styles.css`](file:///home/pedrohercules/Documentos/RANDANDAN/RANDANDAN/src/styles.css).
2. **Empacotamento das Funções Lambda**:
   - **`lambda/profile-image/index.mjs`**: não possui dependências externas (usa apenas `@aws-sdk/client-s3` e `@aws-sdk/client-dynamodb`, já embutidos no runtime Node.js 20.x/22.x da AWS Lambda). Pode ser colado diretamente no editor inline do console AWS Lambda.
   - **`lambda/gemini-chat/index.mjs`**: utiliza `@strands-agents/sdk` e `@google/genai`. Sempre que alterar `lambda/gemini-chat/index.mjs`, regere o `function.zip` excluindo `@aws-sdk/*` e arquivos `.d.ts`/`.map` para mantê-lo abaixo de 10 MB (~6,9 MB):
     ```bash
     cd RANDANDAN/lambda/gemini-chat
     rm -f function.zip
     zip -q -r function.zip index.mjs package.json node_modules -x "node_modules/@aws-sdk/*" "node_modules/*/*.d.ts" "node_modules/*/*.map"
     ```
3. **Comandos de Verificação e Build**:
   ```bash
   cd RANDANDAN
   npx ng test --watch=false   # Executa os 16 testes unitários no Vitest (5 arquivos .spec.ts)
   npm run build               # Executa generate-env.mjs + ng build + postbuild-spa.mjs
   ```

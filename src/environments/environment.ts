// GERADO AUTOMATICAMENTE por scripts/generate-env.mjs — não edite manualmente.
// Os valores vêm do arquivo .env (local) ou das variáveis de ambiente do processo (CI/Amplify).

export const environment = {
  "cognito": {
    "userPoolId": "us-east-1_BlTSoVg3o",
    "userPoolClientId": "70tt8vqjs25aecfgs9ncvsedcs",
    "oauthDomain": "us-east-1bltsovg3o.auth.us-east-1.amazoncognito.com",
    "redirectSignIn": [
      "http://localhost:4200/login",
      "https://pedrohercules.dengoso.web.ufersa.dev.br/login",
      "https://www.pedrohercules.dengoso.web.ufersa.dev.br/login"
    ],
    "redirectSignOut": [
      "http://localhost:4200/",
      "https://pedrohercules.dengoso.web.ufersa.dev.br/",
      "https://www.pedrohercules.dengoso.web.ufersa.dev.br/"
    ]
  },
  "websocketUrl": "wss://chat.pedrohercules.dengoso.web.ufersa.dev.br",
  "profileApiUrl": "https://api.pedrohercules.dengoso.web.ufersa.dev.br/profile"
};

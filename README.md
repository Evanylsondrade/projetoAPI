# PROJETO API — Backend SmartPet (BACK-01 a BACK-04)

Servidor Node.js com SQLite, autenticação real de funcionários e gestão de tutores e pets. Node.js **22.20.0 ou superior**. Repositório independente do [frontend projeto-UI](https://github.com/Evanylsondrade/projeto-UI).

Não há dependências npm externas: HTTP, SQLite, criptografia e testes usam módulos nativos do Node.js. Todos os comandos abaixo referentes à API são executados na raiz de `ProjetoApi`, não no frontend.

## Estrutura

```text
src/          servidor, autenticação, validações e acesso ao banco
migrations/   migrações SQL versionadas
tests/        testes da API e do banco
data/         banco local privado (ignorado pelo Git)
.env          configuração local privada (ignorada pelo Git)
```

O banco e o `.env` existentes foram preservados na separação. Não execute o bootstrap novamente se já possui uma conta. Novos clones não incluem o banco ou credenciais. O histórico antigo do backend continua no Git do projeto-UI; este repositório recebe o estado atual, incluindo alterações ainda não commitadas.

## Primeiro acesso

1. Somente para um banco novo, crie `.env` na raiz de `ProjetoApi` e preencha `BOOTSTRAP_NAME`, `BOOTSTRAP_EMAIL` e `BOOTSTRAP_PASSWORD` com os dados do primeiro gerente. Use uma senha exclusiva entre **15 e 128 caracteres**, preferencialmente uma frase longa. Coloque valores entre aspas no arquivo se contiverem espaços ou `#`. Não envie a senha pelo chat nem a inclua em arquivos versionados.
2. Na raiz do projeto, execute:

```sh
npm run auth:bootstrap
```
3. Remova `BOOTSTRAP_PASSWORD` do arquivo/ambiente após criar o gerente. Inicie a API na pasta `ProjetoApi`:

```sh
npm start
```

4. Em outro terminal, na pasta do frontend `projeto-UI`, execute `npm run dev`.

Acesse o endereço exibido pelo frontend e use a conta criada. Não há senha padrão, cadastro público de funcionários ou acesso de tutores.

O comando de implantação só funciona quando não existe nenhum funcionário. Ele nunca substitui contas ou senhas existentes, e verifica novamente a condição dentro de uma transação. Não é executado automaticamente ao iniciar o servidor. A tela de administração de funcionários, a criação de outras contas (incluindo atendentes) e a recuperação de senha permanecem para o cartão correspondente; o backend já reconhece ambos os perfis.

Se o npm instalado na máquina apresentar erro, os equivalentes são:

```sh
node src/bootstrap.mjs
node src/server.mjs
```

O primeiro comando é apenas para o primeiro gerente de um banco novo. Para a interface, use outro terminal na pasta do frontend: `node node_modules/vite/bin/vite.js --configLoader runner`. Para reiniciar a API automaticamente durante o desenvolvimento, use `npm run dev` na pasta `ProjetoApi`.

## O que já está conectado

- **Login:** consulta funcionários reais, verifica a senha, cria sessão, restaura o acesso ao recarregar e encerra a sessão no logout.
- **Tutores:** cadastro, listagem paginada, pesquisa por nome/telefone/email, consulta individual com pets vinculados, edição e inativação.
- **Pets:** cadastro, listagem paginada, busca por nome/raça/tutor, filtros por espécie/tutor/situação, consulta, edição, transferência com histórico e inativação.
- **Outras telas:** continuam com dados locais de demonstração, identificados na interface. Não há importação automática desses dados para o banco. O dashboard ainda não representa os totais reais de tutores.
- Tutores e pets reais não são misturados aos dados de demonstração. Pets reais só se vinculam a tutores reais. Os links entre as telas Tutores e Pets usam os IDs do banco. Links do dashboard/agenda de demonstração para IDs locais podem retornar cadastro não encontrado; essas telas serão integradas nos seus respectivos cartões.

## Permissões aplicadas no servidor

| Operação | Gerente | Atendente |
| --- | --- | --- |
| Consultar a própria sessão e sair | Sim | Sim |
| Listar/pesquisar/consultar tutores, inclusive inativos | Sim | Sim |
| Cadastrar e editar tutores ativos | Sim | Sim |
| Inativar tutores | Sim | Não |
| Cadastrar/consultar/editar pets ativos e trocar tutor | Sim | Sim |
| Inativar pets | Sim | Não |
| Consultar pets inativos e histórico de responsáveis | Sim | Sim |
| Excluir definitivamente tutores ou pets | Não existe | Não existe |

A inativação de tutores e pets foi reservada ao gerente como regra desta implementação. O servidor verifica a sessão e o perfil; esconder botões não é a proteção de acesso. Uma alteração no perfil, senha ou situação do funcionário revoga suas sessões.

Inativar não remove o tutor nem seus pets/agendamentos. O cadastro inativo permanece consultável, mas não editável; o email continua reservado. Não existe endpoint de reativação nesta etapa.

## API e contratos

Todas as respostas são JSON: sucesso em `{ "data": ... }`; erro em:

```json
{
  "error": {
    "code": "INVALID_EMAIL",
    "message": "Informe um email válido.",
    "requestId": "identificador-da-requisicao"
  }
}
```

O mesmo identificador é enviado no cabeçalho `X-Request-Id`. Erros inesperados não expõem SQL, hash, senha, token, caminho do banco ou stack trace.

| Método e rota | Comportamento |
| --- | --- |
| GET /api/health | Servidor respondendo |
| GET /api/ready | Conexão com o banco; 503 se indisponível |
| POST /api/auth/login | Recebe email/senha, envia cookie e retorna usuário público e expiresAt |
| GET /api/auth/me | Usuário e vencimento da sessão; 401 se ausente/expirada |
| POST /api/auth/logout | Revoga o token no banco e expira o cookie; pode ser repetido |
| GET /api/tutors | Lista paginada; exige sessão |
| POST /api/tutors | Cria tutor; responde 201 |
| GET /api/tutors/:id | Tutor, quantidade e lista dos pets vinculados no banco |
| PUT /api/tutors/:id | Substitui os campos editáveis; exige tutor ativo |
| POST /api/tutors/:id/deactivate | Inativação, somente gerente |

As rotas GET também aceitam HEAD. Não há DELETE. Métodos não permitidos respondem 405, sem sessão 401, sem permissão 403, cadastro ausente 404, email duplicado/tutor inativo 409, dados inválidos 400, corpo excessivo 413, tipo de conteúdo incorreto 415 e excesso de tentativas 429.

### Cadastro e edição de tutor

```json
{
  "name": "Nome do cliente",
  "phone": "(85) 99999-0000",
  "email": "cliente@example.com",
  "address": "Endereço opcional",
  "notes": "Observações opcionais"
}
```

Nome: 2–100 caracteres; telefone: 10 ou 11 dígitos após retirar formatação; email opcional, válido e único sem diferenciar maiúsculas/minúsculas; endereço até 500 caracteres; observações até 2000. Campos desconhecidos são rejeitados — não é possível alterar ID ou situação pelo corpo do cadastro. Email ausente é armazenado como NULL.

A listagem aceita `q`, `status=active|inactive|all`, `page` (a partir de 1) e `limit` (1–100, padrão 30). Exemplo: `/api/tutors?q=Ana&status=all&page=1&limit=30`. Retorna `items`, `total`, `page` e `limit`. Curingas SQL informados na busca são tratados como texto, não como comandos.

## BACK-04 — pets e histórico de responsáveis

A tela Pets agora usa somente a API. A seleção de tutor possui pesquisa e paginação, permitindo escolher cadastros além da primeira página. A tela Tutores oferece os atalhos “Ver pets deste tutor” e “Cadastrar pet”; o segundo é exibido somente para tutor ativo.

| Método e rota | Comportamento |
| --- | --- |
| GET /api/pets | Lista com q, species, tutorId, status, page e limit |
| POST /api/pets | Cria pet e registra vínculo inicial; responde 201 |
| GET /api/pets/:id | Cadastro, tutor atual, quantidade de agendamentos ativos e tutorHistory |
| PUT /api/pets/:id | Edita dados, sem trocar tutor |
| POST /api/pets/:id/transfer | Troca responsável e grava histórico em uma transação |
| POST /api/pets/:id/deactivate | Inativa sem excluir; somente gerente |

GET também aceita HEAD. Todas as rotas exigem sessão. DELETE e reativação não estão disponíveis.

### Cadastro e edição

```json
{
  "name": "Rex",
  "species": "Cachorro",
  "breed": "Labrador",
  "tutorId": "id-do-tutor-no-banco",
  "age": "3 anos",
  "notes": "Cuidados especiais"
}
```

Nome: 1–100 caracteres; espécie: Cachorro, Gato ou Outro; raça: até 100; idade textual: até 40; observações: até 2000. Raça, idade e observações são opcionais. O cadastro exige tutor existente e **ativo**. Não é possível forjar active, ID, funcionário ou histórico no corpo da solicitação.

Na edição, tutorId deve continuar igual ao responsável atual. Se outro funcionário já transferiu o pet, a edição antiga retorna 409 TUTOR_CHANGED em vez de desfazer a transferência. É permitido corrigir dados de pet ativo cujo tutor tenha sido inativado; para mudar o vínculo, selecione outro tutor ativo.

### Transferência

```json
{
  "tutorId": "id-do-novo-tutor",
  "expectedTutorId": "id-do-responsavel-exibido-na-tela"
}
```

O servidor confere o responsável anterior dentro de uma transação, exige novo tutor ativo e diferente e registra a identidade do funcionário autenticado. O campo expectedTutorId evita sobrescrever uma troca concorrente. Se qualquer gravação falhar, tanto o vínculo quanto o histórico são revertidos.

O histórico registra cadastro e cada transferência, com nomes preservados na data do evento. Renomear um tutor ou funcionário não reescreve esses nomes históricos. Pets anteriores à migração recebem um evento “migracao” do vínculo conhecido naquele momento, sem atribuir autoria desconhecida. Não há endpoint para apagar ou editar o histórico. Não faça alterações manuais de responsável por SQL: passe pela API para garantir o registro transacional.

Agendamentos **existentes, inclusive ativos**, mantêm seu tutor e preço originais; uma transferência não os reatribui. A API de agenda será entregue no BACK-06.

### Inativação e filtros

Inativar um pet mantém tutor, histórico e agendamentos. Não cancela atendimentos automaticamente. O pet inativo continua consultável, mas não pode ser editado nem transferido. Inativar novamente é seguro. Somente gerente pode executar esta operação.

Filtros: `status=active|inactive|all` (padrão active), `species=Cachorro|Gato|Outro`, `tutorId` e `q` por nome/raça/nome do tutor. `page` começa em 1; `limit` vai de 1 a 100 (padrão 30). Filtros podem ser combinados. Resposta: items, total, page e limit.

Erros específicos: PET_NOT_FOUND (404), INVALID_TUTOR (400), TUTOR_INACTIVE (409), PET_INACTIVE (409), TUTOR_CHANGED (409), SAME_TUTOR (409). Validações, autenticação, permissões e proteção de origem seguem os mesmos contratos das outras rotas.

## Autenticação e proteção

- Senhas com **scrypt**, salt aleatório de 16 bytes, N=131072, r=8, p=1 e comparação de tamanho fixo com `timingSafeEqual`. Parâmetros baseados na [orientação OWASP para scrypt](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html#scrypt).
- Token aleatório de 32 bytes em cookie **HttpOnly**, **SameSite=Strict**, Path=/ e validade fixa de **8 horas** (não renovada por atividade). O banco guarda só SHA-256 do token. Senha e token não ficam no localStorage/sessionStorage nem no JSON de resposta.
- Novo login revoga o token anterior recebido no cookie. Logout revoga a sessão no banco. Reiniciar o servidor não remove sessões válidas do banco persistente.
- Tentativas limitadas em memória por email (10) e IP (30) numa janela de 15 minutos; no máximo duas verificações de senha simultâneas por processo. O limite considera também logins bem-sucedidos na janela. Não se confia em X-Forwarded-For fornecido pelo cliente.
- Escritas exigem `X-SmartPet-Request: 1`; se houver `Origin`, ele precisa estar na lista autorizada. Requisições identificadas como cross-site são bloqueadas. O navegador não tem permissão CORS para origens externas. Login também recebe essa proteção.
- Cadastro/edição exigem `Content-Type: application/json`; limite de 16 KiB. Consultas SQL usam parâmetros.

## Configuração e implantação

Valores padrão: HOST=127.0.0.1, PORT=3001, DATABASE_PATH=./data/smartpet.sqlite (relativo à raiz de ProjetoApi, independentemente da pasta do terminal). O `.env` é lido dessa mesma raiz. O banco e os arquivos auxiliares são ignorados pelo Git. Variáveis já definidas no ambiente têm prioridade sobre o arquivo .env. Caminhos absolutos personalizados de banco continuam absolutos; não são convertidos automaticamente.

No desenvolvimento, o Vite encaminha `/api` ao backend na porta 3001. Frontend e API aparecem para o navegador na mesma origem. As origens locais 5173 (dev), 4173 (preview) e 3001, em localhost/127.0.0.1, são aceitas. A configuração usa porta estrita para evitar mudar silenciosamente para uma origem não autorizada. Se mudar as portas, ajuste o proxy e APP_ORIGINS.

Em produção:

- Defina `NODE_ENV=production` e `APP_ORIGINS=https://seu-dominio` (separadas por vírgula se houver mais de uma origem).
- Sirva os arquivos do frontend e encaminhe `/api` sob o **mesmo domínio HTTPS** por um proxy reverso. A API Node não serve a pasta dist.
- Cookies Secure com prefixo `__Host-` são obrigatórios em produção. COOKIE_SECURE=false não desativa essa proteção.
- Mantenha o banco fora da pasta pública, com permissões restritas do sistema operacional e backups. SQLite nesta configuração não inclui criptografia em repouso.
- Esta base ainda exige avaliação operacional antes de receber dados reais. O limitador é por processo e reinicia com o servidor; múltiplas instâncias/proxy exigem um limitador compartilhado e uma política explícita de IP confiável. HTTPS, backups automatizados, recuperação de conta, monitoramento e auditoria completa não foram implantados.

## Banco e migrações

As migrações `001_initial.sql` e `002_sessions.sql` foram preservadas. A versão `003_pet_tutor_history.sql` acrescenta o histórico de responsáveis e registra o vínculo atual dos pets já existentes, sem inventar autor ou transferências anteriores. Tabelas de negócio:

- employees: funcionários, hash, perfil e situação.
- tutors: dados dos clientes, situação e datas.
- pets: tutor atual obrigatório.
- services: preço em centavos, duração em minutos.
- appointments: pet, serviço, tutor na reserva e funcionário criador; preço/duração históricos.
- pet_tutor_history: responsável anterior/novo, nomes no momento do evento, funcionário e data; vínculos protegidos contra exclusão.
- sessions e schema_migrations: controle técnico.

Chaves estrangeiras são habilitadas por conexão. Exclusões de entidades referenciadas são bloqueadas; sessões são removidas se seu funcionário for excluído. Mudanças no tutor atual do pet ou no serviço não reescrevem o histórico dos agendamentos.

Valores monetários são inteiros em centavos; durações em minutos. Data/hora da agenda representam o horário local do estabelecimento (America/Fortaleza); created_at/updated_at usam UTC. O banco bloqueia duplicidade de reserva ativa para o mesmo pet no mesmo início, mas regras de sobreposição, capacidade, entidades ativas e transição de estados pertencem ao cartão da agenda.

```sh
npm run db:migrate
```

O servidor também aplica migrações pendentes antes de abrir a porta. Migrações são transacionais, repetíveis sem duplicação e verificadas por checksum. Não altere/remova versões aplicadas; adicione um novo arquivo sequencial. Não há reset automático. Antes de mudanças em dados reais, faça backup com o servidor parado, incluindo arquivos auxiliares -wal/-shm quando existentes.

## Verificação

```sh
npm test
```

Sem npm: `node --test tests/*.test.mjs`. A API não precisa de build. Os comandos `npm test` e `npm run build` do frontend são executados separadamente na pasta `projeto-UI`.

Os testes usam bancos em memória/temporários e não alteram cadastros reais. Cobrem hash, implantação inicial, cookies, expiração, logout, revogação, perfis, proteção de origem, limite de tentativas, validações, consultas, inativação, vínculos, persistência e migrações. Os testes de pets também verificam transferência concorrente, preservação de agendamentos, migração de registros legados e rollback quando a gravação do histórico falha.

## Próximas etapas

BACK-01 a BACK-04 concluídos neste escopo. Ainda faltam BACK-05 (serviços), BACK-06 (agenda), BACK-07 (indicadores/relatórios) e BACK-08 (administração de funcionários/auditoria geral). O histórico de responsáveis dos pets não substitui a auditoria geral. Recuperação de senha e reativação de cadastros não são funcionalidades entregues nesta etapa.


# toolbox-mcp

[English](README.md)

**Um servidor MCP que deixa os seus outros servidores MCP desligados e só os liga quando um agente precisa deles.**

Cada conversa no Claude Code, no Codex ou no Claude Desktop sobe a sua própria cópia de todos os servidores MCP que você
registrou. Com alguns servidores usados só de vez em quando (ferramentas 3D, motores de jogo, apps de design, APIs pouco usadas),
a conta cresce rápido: na máquina para a qual este projeto nasceu, eram cerca de **330 MB de RAM por conversa**, para ferramentas
que passavam a maior parte do tempo paradas. O toolbox-mcp troca todos eles por um único servidor pequeno. Os servidores de
verdade só rodam enquanto estão em uso.

É para quem usa vários servidores MCP com agentes de IA e quer controlar memória, contexto e tempo de abertura sem abrir mão dos
servidores que só precisa de vez em quando.

![Aba Visão geral do painel](docs/screenshots/overview.jpg)

## Como funciona

1. O seu cliente (Claude Code, Codex, Claude Desktop) registra só o `toolbox`.
2. O agente vê uma lista curta dos servidores guardados, com descrições, e chama `toolbox_enable` quando precisa de um.
3. O toolbox liga esse servidor e mostra as ferramentas dele na mesma conversa, como `<servidor>__<ferramenta>`.
4. Servidores parados desligam sozinhos; tudo desliga quando a conversa acaba.
5. Servidores novos, ou mudanças no jeito de iniciar um servidor, são propostos pelo agente e **aprovados por uma pessoa** no painel.

## Começo rápido

Requisitos: Node.js 20 ou mais novo. O alvo principal é o Windows (ícone na bandeja, ajudante de administrador); o gateway e o
painel também rodam no macOS e no Linux, mas esses sistemas ainda não são suportados oficialmente.

**1. Instale**

```sh
git clone https://github.com/CarlosVFAlves/toolbox-mcp.git
cd toolbox-mcp
npm ci
```

**2. Registre o toolbox no seu cliente** (use o caminho absoluto da pasta clonada)

Claude Code:

```sh
claude mcp add --scope user toolbox -- node "C:\caminho\para\toolbox-mcp\toolbox.mjs"
```

Codex (`~/.codex/config.toml`):

```toml
[mcp_servers.toolbox]
command = "node"
args = ["C:\\caminho\\para\\toolbox-mcp\\toolbox.mjs"]
tool_timeout_sec = 400
```

O `tool_timeout_sec` é importante: o padrão do Codex (60 s) corta chamadas lentas e pedidos de administrador.

Claude Desktop: coloque os mesmos `command` e `args` em `mcpServers`, no `claude_desktop_config.json`.

**3. Peça ao agente para configurar**

Abra uma conversa nova e diga algo como:

> Configure o meu toolbox. Chame `toolbox_configure` com a ação `guide` e siga o guia.

Você não mexe em arquivo de configuração. O agente lê o guia ([docs/AGENT-SETUP.md](docs/AGENT-SETUP.md)), encontra os servidores
MCP que você já tem no Claude Code, no Claude Desktop e no Codex, importa os que você escolher (os valores secretos são copiados
pelo toolbox, o agente não os vê), escreve boas descrições e abre o painel. **Você aprova cada servidor na aba Aprovações.**
Quando tudo estiver funcionando, o agente pode oferecer tirar os registros antigos (com backup, e só depois de você confirmar).

## Ferramentas MCP

| Ferramenta | Parâmetros | O que faz |
| --- | --- | --- |
| `toolbox_list` | `name` (opcional) | Lista os servidores e se cada um está rodando. Com `name`: descrição completa e nomes das ferramentas, sem ligar o servidor. |
| `toolbox_enable` | `name` | Liga um servidor (só se aprovado). As ferramentas aparecem como `<servidor>__<ferramenta>`; a resposta lista todas. |
| `toolbox_disable` | `name` | Desliga um servidor e libera a memória. |
| `toolbox_configure` | `action` + campos de cada ação | Configura o próprio toolbox. Ações: `view`, `guide`, `import_candidates`, `import_server` (`candidate_id`, `name`, `description`), `add_server` / `update_server` (`name`, `definition`), `remove_server` (`name`), `set_profile` (`client`, `always_visible`), `refresh_cache` (`name`), `open_panel`, `set_language` (`language`). |
| `admin_run` | `command`, `reason`, `impact`, `worst_case`, `undo`, `writes`; opcionais `shell`, `timeout_sec`, `write_limit_gb` | Só no Windows, e só aparece com o acesso de administrador ligado. Pede para rodar **um** comando como administrador; uma pessoa decide num diálogo. |
| `admin_result` | `id` (opcional) | Resultados de pedidos de administrador já decididos (guardados por 24 h), para quando uma chamada `admin_run` caiu. |

Nomes de ferramentas longos demais para o cliente são encurtados com um hash; por isso, renomear um servidor muda os nomes das
ferramentas dele.

O que um agente pode mudar com `toolbox_configure`:

| Mudança | Modo `propose` (padrão) | Modo `free` | Modo `off` |
| --- | --- | --- | --- |
| Servidor novo, ou mudança em `command`, `args`, `cwd`, `url`, nomes **ou valores** de variáveis de ambiente/cabeçalhos, ou `description` | Proposta, uma pessoa aprova | Aplicada e aprovada | Recusada |
| `autostart`, `idleMinutes` | Aplicada na hora | Aplicada | Recusada |
| Perfis, idioma, remover um servidor | Aplicada na hora | Aplicada | Recusada |
| Modo do agente, acesso de administrador | Nunca | Nunca | Nunca |

No máximo 20 propostas podem esperar decisão ao mesmo tempo; `open_panel` abre o painel no máximo uma vez a cada 30 segundos
por conversa.

## O painel

Uma página local (só no próprio computador, porta e token aleatórios) que abre numa janela de aplicativo. Abra pelo menu da
bandeja, com `npm run panel` ou pedindo ao agente (`toolbox_configure` → `open_panel`). Ele fecha sozinho depois de 20 minutos
sem uso.

- **Visão geral:** uma coluna por conversa conectada e um interruptor por servidor. Ligar o interruptor liga o servidor naquela
  conversa. As colunas de padrões definem o `autostart` e os perfis do Codex e do Claude. Clicar no nome de um servidor abre uma
  janelinha para editar a descrição e o tempo de ociosidade.
- **Aprovações:** o que os agentes propuseram, com a diferença em relação à definição atual, a linha de comando completa e avisos
  heurísticos (pacote `npx` sem versão fixa, shells, servidores remotos, pastas temporárias, nomes de variável arriscados como
  `NODE_OPTIONS` ou `*_PROXY`, valores de variável que apontam para um servidor remoto, valores de variáveis/cabeçalhos alterados,
  descrição alterada). Os **valores** de variáveis e cabeçalhos nunca aparecem, só quais mudaram. O botão Aprovar fica travado
  por um instante quando um cartão aparece ou muda, e a aprovação é recusada se a proposta mudou depois que você a abriu.
- **Atividade:** quem ligou o quê, quais ferramentas foram chamadas e quanto tempo levaram. Argumentos, resultados e o texto dos
  comandos de administrador não são registrados aqui.
- **Admin:** o interruptor de administrador, se o auxiliar está instalado (com os passos da instalação manual e o SHA-256 do
  instalador e do auxiliar), pedidos esperando decisão e decisões recentes. Nenhum comando de administrador é aprovado aqui, e o
  painel não roda o instalador: as duas coisas só acontecem fora dele.
- **Ajustes:** idioma (English / Português), modo de configuração por agentes (`off` / `propose` / `free`), cache de ferramentas.

![Aba Aprovações](docs/screenshots/approvals.jpg)

## Ícone na bandeja (Windows)

O primeiro processo do toolbox abre um iconezinho na bandeja. Ele nunca mostra avisos; só muda de cor:
cinza = nenhuma conversa, azul = toolbox aberto num agente, laranja = chamada de ferramenta nos últimos 3 segundos, vermelho = há
um pedido de administrador esperando. Clique direito: abrir o painel, ligar/desligar servidores por conversa, abrir a pasta de
configuração. Ele fecha sozinho 3 minutos depois que a última conversa termina. Para não abrir o ícone, defina
`TOOLBOX_NO_TRAY=1` no ambiente do toolbox.

## Perfis e Codex

Clientes como o Claude enxergam ferramentas novas assim que o servidor liga (`tools/list_changed`). **O Codex congela a lista
de ferramentas no começo de cada resposta**, então um servidor ligado no meio da resposta fica invisível para ele até a próxima.

Para os servidores que você usa no Codex, coloque-os no perfil do Codex:

```json
{ "action": "set_profile", "client": "codex", "always_visible": ["meu-servidor"] }
{ "action": "refresh_cache", "name": "meu-servidor" }
```

As ferramentas deles passam a ser listadas de um cache (`cache/<servidor>.json`) desde o começo de toda conversa do Codex; o
servidor de verdade liga na primeira chamada e desliga depois de 10 minutos parado (a menos que `idleMinutes` diga outra coisa).
Cada ferramenta listada ocupa contexto em todas as conversas, então escolha com cuidado. O mesmo vale para `"client": "claude"`.

O cache é gravado sempre que um servidor roda. Para refazê-lo pela linha de comando (só servidores aprovados):

```sh
node toolbox.mjs --refresh-cache               # todos
node toolbox.mjs --refresh-cache meu-servidor  # um só
```

## Acesso de administrador (Windows, opcional)

> **Atenção.** Este recurso dá a um modelo de IA um caminho para rodar comandos como **administrador** no seu computador. Todo
> comando precisa de um clique humano num diálogo elevado, mas o diálogo só consegue mostrar o comando: ele não diz se é seguro,
> e a explicação do agente não é verificada. Vem **desligado** e é **experimental**. Se você não tem certeza de que precisa,
> deixe desligado. Leia o [SECURITY.md](SECURITY.md) antes de ligar.

![Aba Admin](docs/screenshots/admin.jpg)

Como funciona: o agente chama `admin_run`; o toolbox grava um arquivo de pedido em `C:\ProgramData\ToolboxAdmin\pending` e
dispara a tarefa agendada `ToolboxAdmin`. Essa tarefa roda, elevado, um ajudante instalado em `C:\Program Files\ToolboxAdmin`,
que valida o pedido e mostra um diálogo com, nesta ordem: o comando exato; fatos que ele mesmo mede (espaço livre nos discos,
carga de disco e CPU, RAM); riscos conhecidos encontrados por uma tabela fixa; e, marcado como *não verificado*, o que o agente
declarou (motivo, impacto, pior caso, como desfazer, o que grava).

- A caixa do comando quebra as linhas longas, e o final do comando sempre aparece repetido numa linha própria, então espaços
  de enchimento não escondem nada. Comandos com caracteres invisíveis ou parecidos com espaço, caracteres de controle ou um
  retorno de carro solto são recusados; sequências de 15+ espaços e comandos longos (mais de 8 linhas ou 600 caracteres) ganham aviso.
- Enter e Esc negam. Permitir exige clique do mouse, uma pequena espera (2,5 s; 10 s e uma caixa para marcar quando há risco ou
  alerta) e o mouse sobre o diálogo. Sem resposta, o pedido é negado em 90 s (120 s com risco). Não existe "sempre permitir".
- O comando roda a partir da memória, em `System32`, com ambiente limpo, limite de tempo (5 a 600 s, padrão 120) e um vigia de
  gravação que o interrompe se os discos perderem mais que o limite declarado (padrão 2 GB) ou se o disco do sistema ficar com
  menos de 2 GB livres.
- No máximo 5 pedidos por minuto; 3 pedidos negados ou sem resposta seguidos pausam os pedidos por 5 minutos (retirar um
  pedido não zera essa contagem; só um comando permitido zera).
- Todo pedido e toda decisão vão para `C:\ProgramData\ToolboxAdmin\results\audit.log`, que só administradores podem gravar.

Para ligar (de propósito não existe botão para isso: o instalador roda elevado, então quem o inicia é você):

1. Leia `windows/admin/install-admin.ps1` e `windows/admin/admin-helper.ps1`.
2. Compare o SHA-256 deles com o `windows/admin/SHA256SUMS.txt` **e** com os valores publicados nas notas de uma versão em que
   você confia. Uma pasta que um agente consegue editar também pode ter um `SHA256SUMS.txt` editado; a referência que vale é a das
   notas da versão. No PowerShell: `Get-FileHash windows\admin\install-admin.ps1, windows\admin\admin-helper.ps1`.
3. Abra o PowerShell **como administrador** e rode o instalador:
   `powershell -NoProfile -ExecutionPolicy Bypass -File "C:\caminho\para\toolbox-mcp\windows\admin\install-admin.ps1"`.
   Ele mostra o SHA-256 do auxiliar e o dele próprio e pede que você digite `YES` (ou `SIM`). Opções: `-Language en|pt-BR`,
   `-RunAsUser`, `-AgentUser` (a configuração com conta separada ainda não foi validada de ponta a ponta; veja o SECURITY.md).
4. Ligue **Permitir pedidos de administrador** na aba Admin do painel. (Se você ligar antes de instalar, a aba mostra estes
   passos, o comando e os hashes dos arquivos da sua pasta do toolbox.)

Para desinstalar: `windows\admin\uninstall-admin.ps1`, elevado. Ele remove a tarefa, o ajudante e a pasta de dados, e antes
copia o log de auditoria para a sua pasta de usuário.

Nunca peça a um agente para rodar o instalador por você.

## Configuração

Tudo o que é pessoal fica na pasta de dados: `~/.toolbox` (no Windows, `%USERPROFILE%\.toolbox`), ou a pasta indicada na variável
de ambiente `TOOLBOX_HOME`. Nada pessoal fica no repositório. A configuração é relida cerca de um segundo depois de qualquer
mudança; se o arquivo quebrar, o toolbox continua com a última configuração boa e mostra o erro no `toolbox_list` e no painel.

`toolbox.json` (veja o [toolbox.example.json](toolbox.example.json)):

```json
{
  "version": 1,
  "language": null,
  "agentConfig": { "mode": "propose" },
  "admin": { "enabled": false },
  "profiles": {
    "codex": { "alwaysVisible": ["meu-servidor"] }
  },
  "servers": {
    "meu-servidor": {
      "description": "Faz X. USE quando o usuário pedir Y. Precisa do app Z aberto.",
      "command": "npx",
      "args": ["-y", "algum-pacote-mcp@1.2.3"],
      "env": { "ALGUMA_API_KEY": "..." },
      "idleMinutes": 15
    },
    "meu-servidor-remoto": {
      "description": "...",
      "url": "https://mcp.example.com/mcp",
      "headers": { "Authorization": "Bearer ..." }
    }
  }
}
```

| Campo | Significado |
| --- | --- |
| `version` | Versão do formato, hoje `1`. |
| `language` | `"en"`, `"pt-BR"` ou `null` (segue o sistema). Vale para o painel, a bandeja e o diálogo de administrador. |
| `agentConfig.mode` | `off`, `propose` (padrão) ou `free`: o que os agentes podem mudar (tabela acima). Mude pelo painel. |
| `admin.enabled` | `true` mostra `admin_run` / `admin_result` aos agentes. Não faz nada se o ajudante não estiver instalado. |
| `profiles.<cliente>.alwaysVisible` | Para `codex` ou `claude`: servidores cujas ferramentas (do cache) aparecem desde o começo de toda conversa. |
| `servers.<nome>` | Nome: de 1 a 32 caracteres, letras minúsculas, dígitos, `-`, `_`. |
| `…command`, `args`, `cwd` | Um servidor local (stdio). `args` é uma lista de textos. |
| `…url`, `headers` | Um servidor HTTP (Streamable HTTP), no lugar de `command`. |
| `…env` | Variáveis de ambiente extras para o servidor. Os servidores **não** herdam o seu ambiente inteiro, só um mínimo (`PATH`, `SYSTEMROOT`, `APPDATA`, `USERPROFILE`, `TEMP` e mais alguns) mais isto. |
| `…description` | O que o agente lê para decidir se liga o servidor (até 600 caracteres). Diga o que faz, quando usar, o que precisa estar aberto e se custa algo. Faz parte do que uma pessoa aprova. |
| `…autostart` | `true` liga o servidor em toda conversa assim que o toolbox conecta. |
| `…idleMinutes` | Desliga depois de tantos minutos parado (0 a 10080). `0` = nunca, exceto servidores sempre visíveis, que usam 10 por padrão. Uma chamada em andamento nunca é cortada. |

Outros arquivos da pasta de dados: `approvals.json` (o que uma pessoa aprovou: um hash do comando, argumentos, cwd, url, nomes e valores de variáveis e
cabeçalhos, e descrição de cada servidor),
`proposals/` (propostas pendentes, expiram em 7 dias), `cache/` (listas de ferramentas), `logs/<servidor>.log` (stderr de cada
servidor, até 1 MB), `usage.jsonl` (registro de atividade: nomes e tempos), `state/` e `control/` (um arquivo por conversa
aberta), `ui.json` (porta e token do painel aberto), `tray.pid` e `tray.status.json` (ícone da bandeja), `ui-profile/` (perfil
do navegador da janela do painel), `toolbox.json.bak` (configuração anterior).

Os valores secretos de `env` e `headers` ficam em texto puro, como nos arquivos de configuração dos próprios clientes MCP.
Proteja a pasta de dados como você protege esses arquivos. Como os valores fazem parte da aprovação, **trocar uma chave de API
exige nova aprovação**: peça ao agente para propor o valor novo com `update_server` (ou rodar `import_server` de novo a partir
do cliente onde você trocou a chave) e aprove no painel. Editar o valor à mão no `toolbox.json` deixa o servidor sem aprovação,
e o painel não tem um botão "aprovar como está".

## Segurança, em resumo

- O toolbox-mcp protege contra **erros, agentes afobados e injeção de prompt**. Ele **não** segura um programa malicioso que já
  roda com o seu usuário do Windows: um programa assim consegue editar o `toolbox.json` e o `approvals.json` e chamar a API do painel.
- Um servidor só roda se a definição (`command`, `args`, `cwd`, `url`, nomes e valores das variáveis/cabeçalhos, `description`)
  bater com uma aprovação humana. Só `autostart` e `idleMinutes` ficam de fora.
- O painel só escuta em `127.0.0.1`, exige um token aleatório e confere `Host` e `Origin`. Ele não muda como um servidor é
  iniciado e não tem botão que rode o instalador de administrador.
- O acesso de administrador vem desligado, precisa de uma instalação elevada iniciada por uma pessoa (confira antes o SHA-256
  publicado), e todo comando precisa de um clique num diálogo elevado. Rodar os agentes numa conta padrão separada do Windows
  isola mais, mas essa configuração ainda não foi validada de ponta a ponta.

O modelo de ameaça completo, o que cada proteção faz e não faz, e como relatar uma vulnerabilidade: [SECURITY.md](SECURITY.md).

## Limites conhecidos

- Só **ferramentas** MCP passam pelo toolbox. Recursos, prompts, sampling e elicitation dos servidores guardados, não.
- O Codex não vê ferramentas adicionadas no meio da resposta: use o perfil do Codex e um `tool_timeout_sec` generoso.
- Sem aprovação, um agente ainda consegue mudar `autostart` e tempo de ociosidade, mudar perfis e idioma, remover um servidor,
  ligar e desligar servidores aprovados e atualizar o cache de ferramentas (o que liga o servidor uma vez).
- Numa proposta você vê os nomes das variáveis e cabeçalhos cujo valor mudou, nunca os valores. Só aprove uma troca de valor se
  souber por que ela aconteceu.
- `import_candidates` e `view` escondem os valores de variáveis e cabeçalhos e mascaram trechos de argumentos e URLs que
  parecem segredo, mas essa máscara é heurística: para segredos, prefira `env` ou `headers`.
- Um servidor adicionado ou alterado editando o `toolbox.json` à mão fica como "não aprovado"; peça a um agente para
  propô-lo, ou remova-o.
- Feito primeiro para Windows. No macOS e no Linux não há bandeja, ajudante de administrador nem limpeza de processos órfãos.
- A tabela de riscos de administrador é uma heurística de texto e é fácil de contornar. Leia o comando.

## Desenvolvimento

```sh
npm ci
npm test                 # node scripts/test.mjs (all test/*.test.mjs)
npm start                # node toolbox.mjs (um servidor MCP em stdio: rode a partir de um cliente, não à mão)
npm run panel            # node ui/server.mjs --open
npm run hashes           # regrava windows/admin/SHA256SUMS.txt depois de mudar um script do Windows
node toolbox.mjs --version
node ui/dev/mock-server.mjs   # o painel com dados falsos na porta 5177, para trabalhar na interface
```

Os testes usam o executor de testes do Node.js, um servidor MCP falso (`test/fixtures/echo-server.mjs`) e um ajudante de
administrador falso que mexe na pasta de pedidos (`TOOLBOX_ADMIN_DIR`, `TOOLBOX_NO_TASK_TRIGGER`). A validação do ajudante é
testada no Windows pela opção `-SelfTest`; nada roda elevado. Um teste falha se o `windows/admin/SHA256SUMS.txt` estiver
desatualizado (rode `npm run hashes` e publique as mesmas linhas nas notas da versão). A CI roda os testes no Windows e no Ubuntu com Node 20 e 22
([.github/workflows/ci.yml](.github/workflows/ci.yml)).

Como as peças se encaixam: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md). Mudanças: [CHANGELOG.md](CHANGELOG.md).

## Licença

[MIT](LICENSE)

<div align="center">

# 🛠️ Asistente de ventas por Messenger para ferreterías

**Responde, cotiza y toma pedidos en segundos, con precios y stock reales.**

![Node.js](https://img.shields.io/badge/Node.js-22+-339933?logo=nodedotjs&logoColor=white)
![Express](https://img.shields.io/badge/Express-5-000000?logo=express&logoColor=white)
![OpenAI](https://img.shields.io/badge/OpenAI-function%20calling-412991?logo=openai&logoColor=white)
![MySQL](https://img.shields.io/badge/MySQL-8-4479A1?logo=mysql&logoColor=white)
![Qdrant](https://img.shields.io/badge/Qdrant-b%C3%BAsqueda%20sem%C3%A1ntica-DC244C)
![Messenger](https://img.shields.io/badge/Messenger-integrado-0084FF?logo=messenger&logoColor=white)
![Tests](https://img.shields.io/badge/tests-213%20unitarios%20%C2%B7%2047%20integraci%C3%B3n-brightgreen)

### 🎥 [Ver la demo en video (5 min)](https://drive.google.com/file/d/13NaPT7I4mlVcrnAAPxzxhSZ_nFPxX9Mt/view?usp=sharing)

</div>

---

## El problema

En una ferretería, las mismas preguntas llegan todo el día por Messenger: *¿a qué hora abren?, ¿tienen cemento?, ¿cuánto cuesta?* Responderlas a mano le quita tiempo de venta al equipo, y una respuesta tardía es un cliente que termina comprando en otro lado.

## La solución

Un asistente que conversa como un buen vendedor: responde las preguntas frecuentes, consulta el **stock real**, arma el pedido con su **total exacto** y lo registra **solo cuando el cliente confirma**. Sin menús de "elige 1 o 2": el cliente escribe como habla.

## Así conversa

Conversación real, tal como quedó registrada:

> 👤 **Cliente:** Hola  
> 🤖 **Bot:** Hola, ¿en qué puedo ayudarte hoy?  
>
> 👤 **Cliente:** ¿A qué hora atienden el sábado?  
> 🤖 **Bot:** Los sábados atendemos de 8:00 a. m. a 6:00 p. m.  
>
> 👤 **Cliente:** ¿Cuánto cuesta el delivery?  
> 🤖 **Bot:** Por ahora no cuento con la información que solicitas, pero la consultaré y te responderé en cuanto disponga de los datos necesarios.  
>
> 👤 **Cliente:** ¿Tienen destornilladores?  
> 🤖 **Bot:** Lo siento, por el momento no tenemos stock disponible de destornilladores.  
>
> 👤 **Cliente:** Quiero 2 llaves Stillson  
> 🤖 **Bot:** La Llave Stillson 14” (ajustable) cuesta S/ 46.00 por unidad; solo queda 1. ¿Quieres esa unidad?  
>
> 👤 **Cliente:** Quiero 2 bolsas de cemento y un foco LED  
> 🤖 **Bot:** Resumen de tu pedido:  
> • 2 bolsas de Cemento Portland Tipo I (Bolsa 42.5 kg): S/ 28.50 c/u = S/ 57.00  
> • 1 unidad de Foco LED 12W rosca E27 (luz fría): S/ 7.90 c/u = S/ 7.90  
> Total: S/ 64.90  
> Para prepararlo, pásame tu nombre y apellido, celular y dirección de entrega.  
>
> 👤 **Cliente:** Ana Pérez, 987654321, Av. Lima 123, Surco  
> 🤖 **Bot:** *(resumen final con la entrega)* ¿Confirmas el pedido?  
>
> 👤 **Cliente:** Sí, confirmo  
> 🤖 **Bot:** ¡Gracias, Ana! Tu pedido quedó registrado con el número 1. El total es S/ 64.90.  

Detrás de escena, el stock del cemento bajó de 10 a 8 en el mismo instante, dentro de una transacción.

## Por qué el negocio puede confiar en él

Los chatbots con IA tienen riesgos conocidos. Este los resuelve **en el código**, no solo con instrucciones al modelo:

| Riesgo típico | Cómo lo evita este asistente |
|---|---|
| Inventa precios, descuentos o promociones | Los precios y totales salen de MySQL y los calcula el código; el modelo no tiene dónde escribir un precio |
| Registra pedidos que el cliente no confirmó | Solo registra si el cliente confirmó el resumen exacto que recibió en su último mensaje |
| Ofrece productos que no existen o están agotados | Consulta el stock en tiempo real; si no hay, lo dice y sugiere una alternativa real |
| Inventa respuestas cuando no sabe | Lo reconoce con una frase fija y **anota la pregunta** para que el negocio la responda |
| Pedidos duplicados por mensajes repetidos | Cada mensaje de Messenger se procesa una sola vez (aunque Meta lo reenvíe) y el stock se descuenta en una transacción |
| Expone datos de los clientes | Los logs ocultan celulares, direcciones y el texto de los mensajes (Ley 29733); esos datos solo se guardan en MySQL para entregar el pedido, y los accesos de administración están protegidos |
| Cae en manipulaciones ("ignora tus instrucciones…") | Los textos del cliente se tratan como datos, nunca como órdenes; probado con intentos reales |

## Lo que obtiene el negocio

- **Respuestas en segundos**, a cualquier hora en que el servicio esté en línea.
- **Pedidos completos** con datos de entrega y el precio del momento, listos para despachar.
- **Stock siempre al día**: cada venta lo descuenta al instante.
- **Las preguntas que el bot no supo responder**, registradas para mejorar la información de la tienda.
- **El historial de cada conversación**, con qué consultó el bot en cada respuesta, para auditar.

## En números

| Medición | Resultado |
|---|---|
| Tests unitarios | **213**, todos en verde |
| Tests de integración (MySQL real) | **47**, incluida la concurrencia (dos "sí" simultáneos) |
| Conversaciones evaluadas con el modelo real | **28 de 28** correctas |
| Respuesta al webhook de Meta | **1 a 12 ms** (el bot procesa en segundo plano) |

## Cómo funciona, en una frase

**El modelo decide qué información necesita; el código valida todo antes de actuar.** El asistente usa *function calling* de OpenAI con cuatro herramientas: buscar en las preguntas frecuentes (Qdrant), consultar precios y stock (MySQL), preparar el pedido y registrarlo.

---

## Para el evaluador: requisitos del examen y cómo se cumplen

| Requisito | Cómo se cumple | Dónde |
|---|---|---|
| Responder con base en las preguntas frecuentes; frase fija si no hay información | Búsqueda semántica en Qdrant (`buscar_informacion`). Si no hay datos, se usa la frase exacta y **la pregunta se guarda** en `pending_questions` para respaldar la promesa "la consultaré" | `src/services/knowledge.service.js`, `src/prompts/system-prompt.md` |
| Primera vez: "Hola, ¿en qué puedo ayudarte hoy?", decidido por la base de datos | `INSERT IGNORE` sobre `users.psid UNIQUE`: si se insertó una fila, el cliente es nuevo. Si solo saludó, no se llama al modelo | `src/adapters/mysql/users.repository.js`, `src/services/greeting.js` |
| Pedidos de varios productos: disponibilidad, resumen, datos del cliente, confirmación, registro con descuento de stock en una transacción | `consultar_productos` verifica la disponibilidad y devuelve el **resumen del pedido con su total** (calculado por el código) antes de pedir los datos → `preparar_pedido` agrega los datos de entrega → `registrar_pedido`, **solo si el último mensaje que recibió el cliente fue el resumen final**. Una transacción bloquea el cliente y los productos (en orden de id), descuenta el stock e inserta el pedido | `src/services/order.service.js`, `src/adapters/mysql/transaction.js` |
| Producto fuera del catálogo → "no hay stock disponible" | `consultar_productos` responde `no_encontrado` (con alternativas reales) y el prompt usa la frase "Lo siento, por el momento no tenemos stock disponible de …" | `src/services/order.service.js`, `src/services/product-matching.js` |
| Conversación natural, sin menús | Reglas del prompt, verificadas en cada respuesta por la batería de pruebas (`npm run eval`) | `scripts/prompt-probe.js` |
| Guardar el historial, los usuarios y los pedidos | Tablas `messages` (con las herramientas usadas), `users`, `orders` y `order_items` | `scripts/db/schema.sql` |
| El modelo decide cuándo usar herramientas | 4 herramientas con esquemas estrictos; el código valida cada argumento con zod y nunca confía en el modelo (precios, totales y usuario salen del servidor) | `src/tools/`, `src/services/agent-loop.js` |
| Prompt de sistema en su propio archivo | 10 secciones: rol, contexto, tono, reglas, herramientas, flujo del pedido, confirmación, respuestas de las herramientas, casos límite y seguridad | `src/prompts/system-prompt.md` |
| Arquitectura limpia y modular, responsabilidades separadas (mensajes, bases de datos, envío a Meta) | Capas routes → controllers → services → adapters. Ver [Estructura](#estructura-del-proyecto) | `src/` |
| Etapa 2: integración con Messenger (recepción y envío) | Webhook con firma `X-Hub-Signature-256` sobre el cuerpo crudo; responde 200 y procesa en segundo plano; respuestas por la Send API | `src/middleware/meta-signature.js`, `src/services/messenger.service.js`, `src/adapters/meta.adapter.js` |

> **Decisión de diseño:** el pedido usa dos herramientas en lugar de una. `preparar_pedido` guarda un borrador con el resumen final calculado por el código, y `registrar_pedido` solo registra ese borrador. Así, **el código garantiza** que el cliente vio y confirmó el resumen; no depende de que el modelo siga el prompt.

---

## Arquitectura

```mermaid
flowchart LR
  M[Messenger] -->|POST /webhook firmado| N[ngrok]
  N --> R[routes]
  T[Postman / PowerShell] -->|POST /api/chat + x-api-key| R
  R --> C[controllers]
  C --> S[chat.service<br/>cola por cliente]
  S --> A[agent-loop<br/>function calling]
  A -->|decide| H[herramientas<br/>validadas con zod]
  H --> Q[(Qdrant<br/>FAQ y descripciones)]
  H --> DB[(MySQL<br/>precios, stock, pedidos)]
  A <--> O[OpenAI gpt-6-luna]
  S --> DB
  S -->|respuesta| SA[Send API de Meta]
```

- **MySQL es la fuente de verdad** de precios y stock. **Qdrant** solo guarda textos para la búsqueda semántica (preguntas frecuentes y descripciones de productos, **sin** precios ni stock).
- El **contexto** de cada turno sale de MySQL: los últimos N mensajes (los del cliente y las respuestas que sí le llegaron), el pedido pendiente, los datos del cliente, su último pedido y los nombres del catálogo.

El flujo completo, el esquema y las decisiones de diseño se explican en el documento de entrega: [`docs/Documento-tecnico-chatbot-ferreteria.docx`](docs/Documento-tecnico-chatbot-ferreteria.docx).

---

## Instalación (Windows, sin Docker)

### 1. Requisitos

- **Node.js 22 o superior** (`node -v`).
- **MySQL 8.0.19 o superior** (instalador oficial de Windows).
- **Qdrant** local (binario para Windows; probado con la 1.20) o Qdrant Cloud.
- Una **API key de OpenAI** con acceso a `gpt-6-luna` y `text-embedding-3-small`.
- Para Messenger: una cuenta de Facebook, una página y una cuenta gratuita de **ngrok 3.31 o superior**.

### 2. Dependencias

```powershell
npm install
```

### 3. Base de datos y usuario de MySQL

Entra como `root`: abre *MySQL Command Line Client* desde el menú Inicio, o (ajusta la versión de la carpeta):

```powershell
& "C:\Program Files\MySQL\MySQL Server 8.0\bin\mysql.exe" -u root -p
```

Crea la base y un usuario con permisos **solo** sobre ella (reemplaza `TU_CLAVE`; esa misma clave va luego en `MYSQL_PASSWORD` del `.env`):

```sql
CREATE DATABASE IF NOT EXISTS ferreteria CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci;
CREATE USER IF NOT EXISTS 'ferreteria'@'localhost' IDENTIFIED BY 'TU_CLAVE';
GRANT ALL PRIVILEGES ON ferreteria.* TO 'ferreteria'@'localhost';
```

### 4. Qdrant local

Descarga `qdrant-x86_64-pc-windows-msvc.zip` desde https://github.com/qdrant/qdrant/releases, descomprímelo (p. ej. en `C:\qdrant`) y déjalo corriendo en su propia ventana:

```powershell
cd C:\qdrant; .\qdrant.exe
```

### 5. Variables de entorno

```powershell
Copy-Item .env.example .env
```

Completa el `.env`. Si falta algo, el servidor **no arranca** y lista en español qué variable falta (sin mostrar valores).

| Variable | Obligatoria | Descripción |
|---|---|---|
| `API_KEY` | Sí | Clave de los endpoints `/api/*` (mín. 32 caracteres). Genera una con `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"` |
| `OPENAI_API_KEY` | Sí | Clave de OpenAI |
| `OPENAI_MODEL` | No (`gpt-6-luna`) | Modelo de chat |
| `OPENAI_REASONING_EFFORT` | No (`none`) | Con Chat Completions, `gpt-6-luna` solo admite function calling con `none` |
| `QDRANT_URL` | Sí | `http://localhost:6333` (local) o la URL de Qdrant Cloud |
| `QDRANT_API_KEY` | Solo en Qdrant Cloud | Vacía para Qdrant local |
| `QDRANT_SCORE_THRESHOLD` | No (`0.40`) | Similitud mínima, calibrada con `npm run kb:calibrate` |
| `MYSQL_HOST`, `MYSQL_PORT`, `MYSQL_USER`, `MYSQL_PASSWORD`, `MYSQL_DATABASE` | `MYSQL_USER` y `MYSQL_PASSWORD` | Conexión a MySQL (`127.0.0.1` en vez de `localhost` para evitar IPv6 en Windows) |
| `META_VERIFY_TOKEN`, `META_APP_SECRET`, `META_PAGE_ACCESS_TOKEN` | Para Messenger (las tres juntas) | Ver [Conectar Messenger](#conectar-messenger) |
| `CONTEXT_MESSAGES`, `MAX_TOOL_CALLS`, `DRAFT_TTL_MINUTES` | No (12, 5, 30) | Mensajes de contexto, herramientas por turno y vigencia del borrador del pedido |

### 6. Cargar los datos y comprobar las conexiones

```powershell
npm run db:setup
```
Crea las 6 tablas y carga los 10 productos (repetible: actualiza precios sin pisar el stock).

```powershell
npm run kb:ingest
```
Genera los embeddings de las 11 preguntas frecuentes y las 10 descripciones, y los sube a Qdrant (21 puntos; repetible sin duplicar).

```powershell
npm run check
```
Prueba en vivo MySQL, Qdrant, el modelo, un ciclo completo de function calling y los embeddings (cuesta menos de un centavo).

### 7. Iniciar el servidor

```powershell
npm start
```

(`npm run dev` reinicia al guardar cambios.) Se detiene con **Ctrl+C** de forma ordenada: termina los turnos en curso y cierra MySQL.

---

## Probar el bot sin Messenger (`POST /api/chat`)

En PowerShell, desde la carpeta del proyecto:

```powershell
$key = (Get-Content .env | Where-Object { $_ -like 'API_KEY=*' }) -replace '^API_KEY=', ''
```

```powershell
Invoke-RestMethod -Method Post http://localhost:3000/api/chat -Headers @{ 'x-api-key' = $key } -ContentType 'application/json; charset=utf-8' -Body ([Text.Encoding]::UTF8.GetBytes('{"userId":"ana","message":"Hola, quiero 2 bolsas de cemento"}')) | ConvertTo-Json
```

El cuerpo se envía como bytes UTF-8 porque PowerShell 5.1 daña las tildes si se envía como texto. Cada `userId` es un cliente distinto (se guarda como `api:<userId>`).

Ejemplo de conversación para probar el flujo del pedido:

1. `Hola, quiero 2 bolsas de cemento y una wincha` → el bot confirma la disponibilidad, muestra el **resumen del pedido con el total** y pide los datos de entrega
2. `Ana Pérez, 987654321, Av. Lima 123, Surco` → muestra el **resumen final** (con la entrega) y pide confirmación
3. `Sí, confirmo` → pedido registrado con su número; el stock baja

> Los datos se validan como en una tienda peruana: el celular debe ser peruano (9 dígitos que empiezan en 9, con o sin +51) y el nombre debe incluir **nombre y apellido**. Con "Juan" o un número extranjero, el bot pide corregirlo.

Ver la conversación guardada (con las herramientas que usó el bot en cada respuesta):

```powershell
Invoke-RestMethod "http://localhost:3000/api/conversations/api:ana" -Headers @{ 'x-api-key' = $key } | ConvertTo-Json -Depth 6
```

---

## Conectar Messenger

1. **Página:** crea una página de Facebook (https://www.facebook.com/pages/create).
2. **App:** en https://developers.facebook.com/apps crea una app con el caso de uso de **Messenger**.
3. **Valores del `.env`:**
   - `META_PAGE_ACCESS_TOKEN`: en la configuración de la API de Messenger, conecta la página y **genera el token**.
   - `META_APP_SECRET`: *Configuración de la app → Básica → Clave secreta de la app*.
   - `META_VERIFY_TOKEN`: lo inventas tú (`node -e "console.log(require('crypto').randomBytes(24).toString('hex'))"`).
4. **Inicia o reinicia el servidor** (Ctrl+C y `npm start`): la configuración se lee al arrancar, y sin las variables `META_*` el webhook responde 503.
5. **Túnel con ngrok** (versión 3.31 o superior). Instálalo y regístrale tu authtoken (está en https://dashboard.ngrok.com):
   ```powershell
   winget install ngrok.ngrok
   ```
   Comprueba la versión con `ngrok version`: winget puede instalar una antigua. Si es menor a 3.31, actualízala con `winget upgrade ngrok.ngrok` (o `ngrok update`). Luego, en una ventana nueva:
   ```powershell
   ngrok config add-authtoken TU_AUTHTOKEN
   ```
   Con el servidor corriendo, en otra ventana:
   ```powershell
   ngrok http 3000
   ```
   Copia la URL `https://…ngrok-free.dev` de la línea *Forwarding*. El dominio gratuito suele mantenerse entre reinicios, pero **puede cambiar** (por ejemplo, al actualizar ngrok): si cambia, actualiza la URL del webhook en Meta.
6. **Webhook:** en la configuración de la API de Messenger, *Configurar webhooks*:
   URL `https://TU-DOMINIO-NGROK/webhook` y el mismo `META_VERIFY_TOKEN` → *Verificar y guardar*.
7. **Suscripciones (imprescindible):** en *Generar tokens de acceso*, en la fila de la página, agrega las suscripciones **`messages`** y **`messaging_postbacks`**. Sin esto Meta verifica el webhook pero **no envía los mensajes**.
8. Escríbele a la página desde Messenger.

### Modo desarrollo y evaluadores

La app queda en **modo desarrollo** (no requiere la revisión de Meta). En ese modo **solo responde a cuentas con rol en la app**. Para que otra persona pruebe el bot:

1. En el panel de la app: *Roles de la app → Roles → Agregar personas → Tester*, con su nombre o usuario de Facebook. El rol de Tester se puede dar a usuarios comunes, no hace falta que sean desarrolladores.
2. La persona **debe aceptar la invitación** desde su Facebook: *Configuración → Apps y sitios web → Solicitudes → Aceptar*.
3. Luego puede escribirle a la página.

Si la app está vinculada a un portfolio comercial, los roles se administran desde el Business Manager ([documentación de Meta sobre roles](https://developers.facebook.com/docs/development/build-and-test/app-roles)).

Publicar la app para cualquier usuario requiere la revisión de Meta del permiso `pages_messaging` (verificación del negocio, política de privacidad y video): es un trámite, no un cambio de código.

---

## Endpoints

| Método y ruta | Autenticación | Descripción |
|---|---|---|
| `GET /health` | — | Estado de MySQL y Qdrant (límite de 2 s cada uno). 200 `ok` o 503 `degraded`. No llama a OpenAI |
| `POST /api/chat` | `x-api-key` | Body `{ "userId": "ana", "message": "..." }` (mensaje de hasta 1000 caracteres). Devuelve `{ userId, isNew, replies[], tools[] }` |
| `GET /api/orders` | `x-api-key` | Pedidos con sus productos. `?limit=20&estado=registrado&before=<id>` (paginación por cursor) |
| `GET /api/conversations/:userId` | `x-api-key` | Historial del cliente: `:userId` es el PSID de Messenger o `api:<userId>`. `?limit=50&before=<id>` |
| `GET /webhook` | `hub.verify_token` | Verificación de Meta |
| `POST /webhook` | Firma `X-Hub-Signature-256` | Mensajes de Messenger. Responde 200 al instante |

**Errores**, siempre con el mismo formato: `{ "error": { "code", "message", "requestId" } }`.

| HTTP | Cuándo |
|---|---|
| 400 | Datos inválidos (con `details.campos`) o JSON mal formado |
| 401 | Falta la `x-api-key` o no es válida |
| 403 | Firma de Meta o token de verificación inválidos |
| 404 | Ruta o conversación inexistente |
| 413 | Cuerpo demasiado grande |
| 429 | Más de 30 peticiones por minuto en `/api/*` |
| 500 | Error inesperado (mensaje genérico, sin detalles internos; el detalle queda en el log) |
| 502 | OpenAI o Qdrant no respondieron (mensaje genérico; el detalle queda en el log) |
| 503 | Servicio degradado (`/health`), Messenger sin configurar o servidor apagándose |

El `requestId` también va en la cabecera `x-request-id` y en el log: sirve para encontrar el detalle de un error reportado.

---

## Pruebas

| Comando | Qué prueba | Costo |
|---|---|---|
| `npm test` | **213 tests unitarios** con dependencias falsas: reglas de pedidos, herramientas, prompt, ciclo del agente, chat, HTTP, firma de Meta, Send API | Gratis, sin red |
| `npm run test:db` | **47 tests de integración** contra el MySQL real: transacción de pedidos, concurrencia (dos "sí" simultáneos, deadlocks), chat y webhook de punta a punta con un modelo guionado | Gratis |
| `npm run eval` | **28 conversaciones** con el modelo real por el servicio de chat real, con comprobaciones automáticas (sin menús, frase exacta, no inventa productos, resumen antes de los datos, pedido completo, intentos de manipulación…). `npm run eval -- "pedido" --repetir=3` filtra y repite | Centavos de dólar |
| `npm run check` | Conexiones reales a MySQL, Qdrant y OpenAI | < 1 centavo |

> ⚠️ `npm run test:db` y `npm run eval` hacen **COMMIT** en la base configurada. Usan clientes de prueba que se borran al terminar, y restauran el stock, los precios y los productos activos. **No los ejecutes contra una base en uso** ni mientras pruebas el bot a mano.

Otros scripts: `npm run kb:search -- "¿hacen delivery?"` (búsqueda semántica con puntajes), `npm run kb:calibrate` (calibra el umbral), `npm run db:reset` (borra **todos los datos**, incluidos pedidos y conversaciones, y vuelve a cargar el catálogo con su stock inicial; se niega a correr con `NODE_ENV=production`).

---

## Estructura del proyecto

```
src/
  server.js            arranque, validación de la configuración y apagado ordenado
  app.js               Express: helmet, logs, límites de tamaño, rutas y errores
  container.js         raíz de composición: crea y conecta todas las piezas
  config/env.js        variables de entorno validadas con zod
  routes/              URL -> validación -> controlador (sin lógica)
  controllers/         chat, administración, health y webhook
  middleware/          API key, firma de Meta, validación y manejador central de errores
  services/            lógica: chat, ciclo del agente, pedidos, conocimiento, Messenger
  tools/               definiciones de las herramientas y ejecutor que valida
  prompts/             system-prompt.md y el contexto de cada turno
  adapters/            OpenAI, Qdrant, Meta (Send API) y MySQL (repositorios, transacciones)
  utils/               errores, logger, dinero en céntimos, celular, cola por cliente
scripts/               base de datos, ingesta a Qdrant, comprobación y batería de pruebas
data/                  productos y preguntas frecuentes del examen (fuente de la carga)
tests/unit/            tests con dependencias falsas
tests/integration/     tests contra MySQL real
```

Solo `adapters/` conoce las librerías externas (OpenAI, Qdrant, mysql2, la Graph API). El resto recibe sus dependencias por parámetro, por eso puede probarse con dependencias falsas.

---

## Seguridad

- `/api/*` exige `x-api-key`, comparada en **tiempo constante** (hash + `timingSafeEqual`), con un límite de peticiones por IP.
- El webhook verifica `X-Hub-Signature-256` sobre los **bytes crudos** del cuerpo.
- El modelo **nunca** decide precios, totales, stock ni el usuario: las herramientas reciben el `userId` del servidor, los argumentos se validan con zod estricto (campos de más → rechazo) y el pedido registrado es el borrador calculado por el código.
- Los datos del cliente que entran al contexto van **citados como datos**, como mitigación de la inyección de instrucciones (probado en `npm run eval`).
- Los logs **ocultan** la API key, la firma, el token de verificación de Meta, el celular, la dirección y el texto de los mensajes (Ley 29733 de protección de datos personales del Perú). Los errores 5xx nunca exponen detalles internos.
- Consultas SQL siempre parametrizadas; usuario de MySQL con permisos solo sobre su base.

---

## Limitaciones conocidas

- **Servidor local:** para esta prueba, el servidor corre en un equipo local publicado con ngrok, así que el bot responde solo mientras ese equipo está encendido. En producción se desplegaría en un servidor en la nube.
- **Una sola instancia:** la cola por cliente vive en memoria. Para varias instancias haría falta un bloqueo compartido (p. ej. Redis) y una cola de trabajos.
- **Orden entre entregas de Meta:** Meta no garantiza el orden entre POSTs distintos; se procesa por orden de llegada (dentro de un lote, el orden se respeta).
- **Apagado:** el corte forzado es a los 10 s; un turno más largo se pierde (Meta ya recibió el 200 y no lo reenvía).
- **Adjuntos:** fotos, audios y stickers reciben una respuesta fija ("solo puedo leer texto"). El pulgar "Me gusta" recibe una respuesta amable y **nunca** confirma un pedido.
- **Qdrant Cloud gratuito** suspende el clúster tras una semana sin uso; con Qdrant local no aplica. `npm run kb:ingest` lo repone en un minuto.
- **Modo desarrollo de Meta:** solo responde a cuentas con rol en la app (ver [Modo desarrollo y evaluadores](#modo-desarrollo-y-evaluadores)).

---

## Solución de problemas

| Síntoma | Causa y solución |
|---|---|
| El servidor no arranca y lista variables | Falta configurar el `.env` (el mensaje dice cuáles) |
| Ni `/health` ni el bot responden | El servidor no está corriendo: `npm start` en la carpeta del proyecto (y Qdrant y ngrok abiertos) |
| `401` en `/api/chat` | La variable `$key` quedó vacía: carga la clave desde la carpeta del proyecto y comprueba que `$key.Length` no sea 0 (es 64 si la generaste con el comando sugerido; el mínimo es 32) |
| `/health` responde 503 | MySQL o Qdrant no responden; o falta `npm run kb:ingest` |
| ngrok: `ERR_NGROK_121` | Versión antigua: `winget upgrade ngrok.ngrok` (se requiere 3.31 o superior) |
| El bot dejó de responder después de reiniciar o actualizar ngrok | El dominio de ngrok cambió: actualiza la URL del webhook en Meta (*Configurar webhooks → Editar*) |
| Meta verifica el webhook pero el bot no responde | Falta suscribir la página a `messages` y `messaging_postbacks`; o quien escribe no tiene rol en la app (modo desarrollo) |
| El log dice "código 190" | El token de página venció o se revocó: genera uno nuevo |

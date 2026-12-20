# WhatsApp Bot Autoalojado (Baileys + SQLite Local + Panel Web)

Ecosistema completo y 100% autoalojado para vincular tu cuenta de WhatsApp mediante **Pairing Code** (código de 8 dígitos sin escanear QR), ejecutar comandos organizados por temas y administrar credenciales, comandos e historial en **SQLite local** sin depender de servidores externos ni acceso root.

---

## Características principales

- **Motor WhatsApp integrado (`@whiskeysockets/baileys`)**: conexión directa por WebSocket con vinculación por código de emparejamiento y verificación IQ real contra los servidores de WhatsApp.
- **SQLite local puro (`sql.js` WebAssembly)**: guarda llaves de sesión (`auth_creds`, `auth_keys`), comandos personalizados, configuración e historial de actividad en `./data/bot.sqlite` sin requerir compilación nativa (`node-gyp` / C++).
- **Comandos clasificados por temas**:
  - `1.1 Perfil`: identidad, bienvenida y datos del usuario (`!perfil`, `!hola`).
  - `1.2 Bot`: latencia, monitoreo del servidor, tiempo activo y ayuda automática (`!ping`, `!status`, `!uptime`, `!ayuda`).
  - `1.3 Descargas` *(YouTube real)*:
    - `!yt <búsqueda>`: busca en YouTube y muestra los 5 mejores resultados con enlaces listos.
    - `!ytv <url o búsqueda>` *(alias: `!video`, `!ytmp4`)*: descarga y envía **video nativo reproducible de WhatsApp** (MP4 H.264/AAC con miniatura), nunca como documento MP4 suelto.
    - `!yta <url o búsqueda>` *(alias: `!audio`, `!voz`, `!ytmp3`)*: extrae el audio y lo envía como **Nota de Voz (PTT OGG/Opus con forma de onda)**, nunca como archivo MP3.
    - `!play <canción o video>`: busca por nombre en YouTube y lo envía directo como Nota de Voz.
    - `!tt <enlace TikTok>` *(alias: `!tiktok`, `!ttv`, `!ttfotos`)*: descarga videos **sin marca de agua** (MP4 nativo) y publicaciones de fotos/banners como **cards verticales con scroll horizontal** (carrusel en WhatsApp).
    - `!tta <enlace TikTok>` *(alias: `!ttaudio`, `!ttvoz`)*: extrae el audio de TikTok como **Nota de Voz (PTT)**.
    - `!x <enlace X/Twitter>` *(alias: `!tw`, `!twitter`, `!xv`, `!xfotos`)*: descarga fotos, videos y GIFs de X; varias fotos o videos se envían en **carrusel horizontal** en WhatsApp.
    - `!xa <enlace X/Twitter>` *(alias: `!xaudio`, `!xvoz`, `!twa`)*: extrae el audio de un video de X como **Nota de Voz (PTT)**.
    - `!ig <enlace Instagram>` *(alias: `!instagram`, `!insta`, `!reel`, `!igfotos`)*: descarga fotos, videos, reels y carruseles (detectando cada video/foto por separado) en **carrusel horizontal** en WhatsApp.
    - `!iga <enlace Instagram>` *(alias: `!igaudio`, `!igvoz`)*: extrae el audio de reels/videos (y posts de fotos con `IG_COOKIES_B64`) como **Nota de Voz (PTT)**.
  - `1.4 Utilidades`: herramientas y consultas personalizadas.
  - `1.5 Moderación`: `!permisos` (solo propietario) para activar/desactivar respuestas a otros, grupos o chats privados (`on`/`off`).
  - `1.6 General`: comandos varios.
- **Panel de control en 4 pestañas**:
  1. **Vincular**: selector obligatorio de país (inicia en *No elegido* con prefijo vacío), formateo internacional y Pairing Code en tiempo real.
  2. **Comandos**: filtrado por tema, buscador, simulador instantáneo y editor con variables dinámicas (`{nombre}`, `{latencia}`, `{hora}`, `{uptime}`, `{ram}`, `{entorno}`, `{args}`, `{lista_comandos}`).
  3. **Logs**: flujo en vivo por Server-Sent Events (SSE) almacenado en SQLite.
  4. **Ajustes**: prefijo global (`!` o `/`), auto-reconexión, diagnóstico de disco/Node y guía rápida.

---

## ¿Se puede autoalojar en Termux (Android)?

**Sí, y es la opción más estable en Android.**  
Termux te permite instalar **Node.js LTS (>= 20)** nativo (necesario para compilar Vite 8), exponer el servidor HTTP en tu red local o mediante **Cloudflare Tunnel (`cloudflared`)**, y mantener el bot encendido 24/7 en segundo plano con **PM2** y `termux-wake-lock` sin acceso root.

> **Importante:** Instala Termux desde **F-Droid** o el repositorio oficial de **GitHub** (`termux/termux-app`). La versión antigua de Google Play Store ya no recibe actualizaciones de paquetes y fallará al actualizar `pkg`.

---

## Guía de instalación en Termux (paso a paso)

### 1. Preparar Termux e instalar dependencias base

Abre Termux y ejecuta (`ffmpeg` y `yt-dlp` son clave para convertir video nativo H.264/AAC y notas de voz OGG/Opus en WhatsApp):

```bash
pkg update && pkg upgrade -y
pkg install -y git nodejs-lts ffmpeg yt-dlp cloudflared termux-api
```

Verifica que Node.js sea versión 20 o superior:

```bash
node -v
npm -v
```

### 2. Clonar el repositorio y compilar el proyecto

Asegúrate de entrar **dentro** de la carpeta del proyecto (donde está el archivo `package.json` del bot):

```bash
git clone <URL_DE_TU_REPOSITORIO_GITHUB>
cd <NOMBRE_DE_LA_CARPETA>
ls -la
```

Verifica que ves `package.json`, `server.ts`, `server/` y `src/`. Luego instala dependencias y compila el frontend + servidor:

```bash
npm install
npm run build
```

> El comando `npm run build` genera el frontend optimizado en `dist/` y el servidor compilado en `dist-server/server.js`.

### 3. Primer arranque (modo directo)

Inicia el servidor en producción:

```bash
npm run start:termux
```

Verás en la terminal:

```text
[SQLite] DB lista en .../data/bot.sqlite
[Server] Ecosistema WhatsApp Bot activo en http://0.0.0.0:3000 (production)
```

Ahora abre tu navegador en el teléfono o en cualquier dispositivo conectado a la misma red Wi-Fi:

- En el mismo teléfono: `http://127.0.0.1:3000` o `http://localhost:3000`
- Desde tu PC en el mismo Wi-Fi: `http://<IP_DE_TU_TELEFONO>:3000` (puedes ver tu IP en Termux ejecutando `ifconfig` o `ip route`).

---

## Uso del panel y vinculación con WhatsApp

1. Entra en la pestaña **Vincular**.
2. En **País**, selecciona tu país (por defecto aparece *No elegido* y el prefijo vacío por seguridad; también puedes escribir o pegar el número directamente con `+`, por ejemplo `+52...`, `+34...`, `+58...`).
3. Escribe tu número nacional y pulsa **Siguiente**.
4. El bot solicitará un **Pairing Code** de 8 caracteres directamente a WhatsApp.
5. En tu teléfono abre **WhatsApp > Dispositivos vinculados > Vincular un dispositivo > Vincular con número de teléfono** e introduce el código antes de que expire.
6. Una vez conectado, la sesión queda guardada en `data/bot.sqlite` y podrás probar comandos como `!ping`, `!status`, `!perfil` o `!ayuda` desde WhatsApp o desde el simulador en la pestaña **Comandos**.

---

## Mantener el bot vivo 24/7 y acceso HTTPS público

### A. Evitar que Android suspenda Termux

1. Activa el bloqueo de suspensión en Termux:
   ```bash
   termux-wake-lock
   ```
2. En **Ajustes de Android > Aplicaciones > Termux > Batería**, selecciona **Sin restricciones** (desactiva la optimización de batería para Termux y Termux:API si la usas).

### B. Ejecutar en segundo plano con PM2

Instala `pm2` una sola vez de forma global:

```bash
npm install -g pm2
```

Inicia el bot **desde la carpeta raíz del proyecto** (el script `start:prod` verifica y compila `dist/` y `dist-server/server.js` automáticamente si faltan):

```bash
cd ~/<NOMBRE_DE_LA_CARPETA>
pm2 start npm --name whatsapp-bot --cwd ~/<NOMBRE_DE_LA_CARPETA> -- run start:prod
pm2 save
```

Comandos útiles de PM2:

```bash
pm2 status                # Ver estado, RAM y tiempo activo
pm2 logs whatsapp-bot     # Ver logs en tiempo real de Baileys y Express
pm2 restart whatsapp-bot  # Reiniciar el bot
pm2 stop whatsapp-bot     # Detener el bot
```

### C. Exponer el panel por HTTPS con Cloudflare Tunnel (sin abrir puertos)

En una segunda pestaña de Termux (desliza desde el borde izquierdo > *New session*) o dentro de PM2:

```bash
cloudflared tunnel --url http://127.0.0.1:3000
```

Cloudflare mostrará una URL temporal tipo `https://xxxx-xxxx.trycloudflare.com`.

> **Nota importante sobre `trycloudflare.com`:** los subdominios rápidos cambian cada vez que cierras `cloudflared`. Si cierras la terminal o el túnel cae, el subdominio dejará de existir (HTTP 404). Para tener una URL fija permanente, usa un túnel autenticado con dominio propio en Cloudflare Zero Trust (`cloudflared tunnel run <NOMBRE>`).

---

## Despliegue en servidor cloud con GitHub automático (Altare / 4 GB RAM / Node.js)

Sí, este proyecto corre perfectamente en plataformas de hosting para bots como **Altare** (4 GB RAM / 10 GB disco / vCPU 125%) que leen tu repo de GitHub automáticamente:

- **Motor y lenguaje:** Node.js **>= 20.19** (compila TypeScript + React con Vite y `esbuild`, usando `@whiskeysockets/baileys@7.2.0` sin dependencias `git://` para evitar el error `EALLOWGIT`).
- **Base de datos:** usa **SQLite local (`./data/bot.sqlite`)** integrado mediante WebAssembly — no necesitas configurar Redis para que arranque.
- **Los 3 comandos que debes configurar en la plataforma:**
  - **Install command:** `npm install`
  - **Build command:** `npm run build`
  - **Start command:** `npm run start:prod` *(NO uses `node server.ts` directamente en producción; `start:prod` ejecuta `dist-server/server.js` y compila automáticamente si falta `dist-server`)*
- **Almacenamiento persistente:** monta o conserva la carpeta `./data` (o define `SQLITE_DB_PATH` en una ruta persistente) para no perder la sesión de WhatsApp ni tus comandos al redesplegar.
- **Nota sobre YouTube en cloud:** para usar `!ytv` / `!yta` necesitas `ffmpeg` (y opcionalmente `yt-dlp`). Como YouTube suele pedir verificación anti-bot en IPs cloud, usa `YT_COOKIES_B64` (una sola línea Base64 ideal para Altare; puedes generarla con el convertidor local en la pestaña **Ajustes**), `YT_COOKIES` (cabecera `Cookie:`), o `YT_COOKIES_PATH` (ruta a un archivo Netscape `cookies.txt`). Exporta desde **www.youtube.com** en escritorio (no `m.youtube.com` ni `SAPISIDHASH`).

---

## Variables de entorno opcionales (`.env`)

Puedes copiar `.env.example` a `.env` si deseas personalizar el puerto, la ruta de SQLite o el prefijo inicial:

```bash
cp .env.example .env
```

```env
PORT=3000
SQLITE_DB_PATH="./data/bot.sqlite"
BOT_DEFAULT_PREFIX="!"
YT_MAX_VIDEO_SECONDS=900
YT_MAX_AUDIO_SECONDS=1500
YT_MAX_MEDIA_MB=55
YT_COOKIES_PATH=""
YT_COOKIES=""
YT_COOKIES_B64=""
TIKTOK_COOKIES_B64=""
X_COOKIES_B64=""
IG_COOKIES_B64=""
```

> **Tip sobre cookies de YouTube:** exporta `cookies.txt` en formato **Netscape** desde **`www.youtube.com`** en escritorio (por ejemplo con *Get cookies.txt LOCALLY*) para que incluya `SAPISID`, `SID` y `LOGIN_INFO`. Si tu hosting (como Altare) solo acepta variables de texto en una línea, usa el convertidor **100% local** en la pestaña **Ajustes** del panel para copiar `YT_COOKIES_B64=...` directo. Los valores `SAPISIDHASH`, `SAPISID1PHASH` y `SAPISID3PHASH` no funcionan.

---

## Mantenimiento, actualizaciones y copias de seguridad

### 1. Respaldar sesión, comandos y logs

Toda la información persistente del bot (auth de WhatsApp, comandos personalizados, ajustes e historial) vive en **un único archivo**: `data/bot.sqlite`.

Para crear una copia de seguridad en cualquier momento:

```bash
mkdir -p backups
cp data/bot.sqlite "backups/bot-$(date +%Y%m%d-%H%M).sqlite"
```

### 2. Actualizar el código desde GitHub sin perder tu sesión

Las carpetas `data/` y archivos `*.sqlite` están protegidos en `.gitignore`, así que actualizar el repositorio no sobrescribe tu base de datos:

```bash
cd ~/<NOMBRE_DE_LA_CARPETA>
git pull
npm install
npm run build
pm2 restart whatsapp-bot
```

### 3. Solución de problemas comunes

- **Error `EALLOWGIT` / `ERESOLVE` al instalar dependencias (`npm install`)**: actualiza tu repo a la última versión (se actualizó `@whiskeysockets/baileys` a `7.2.0` eliminando por completo las dependencias `github:` que bloquean plataformas como Altare, y se resolvió el conflicto de `esbuild` con Vite 8). Asegúrate también de usar Node.js >= 20.
- **`npm error Missing script: "build"`**: estás un nivel arriba de la carpeta del proyecto (por ejemplo ejecutando `npm` fuera de `<CARPETA_REPO>`). Ejecuta `ls -la` y entra con `cd` a la carpeta que contiene el `package.json` real.
- **`HTTP 404` en local o túnel**: asegúrate de que el proceso de Node esté escuchando en el puerto `3000` (`pm2 status` o `curl http://127.0.0.1:3000/api/health`) y de haber ejecutado `npm run build` antes de `npm run start:termux`.
- **Error de sesión / dispositivo bloqueado**: en la pestaña **Vincular**, usa **Desvincular y borrar auth** para limpiar las llaves viejas en SQLite y vuelve a solicitar un nuevo Pairing Code.

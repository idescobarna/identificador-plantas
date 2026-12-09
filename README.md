# Identificador de plantas

App web para identificar plantas a partir de fotos, usando la API de [Pl@ntNet](https://my.plantnet.org/).
Funciona en el navegador del móvil (abre la cámara directamente) y del ordenador.

## Cómo funciona

```
Móvil / navegador  ──fotos──▶  server.mjs (guarda tu clave)  ──▶  API de Pl@ntNet
                   ◀─resultados──                             ◀──
```

La clave de Pl@ntNet se queda en el servidor y nunca llega al navegador.
Antes de enviarlas, la app reduce las fotos a 1280 px para que suban rápido.

## Puesta en marcha

1. Crea una cuenta gratuita en https://my.plantnet.org y copia tu clave de API
   (en «Settings» → «API key»).
2. Copia la configuración de ejemplo y pega tu clave:
   ```bash
   cp .env.example .env
   ```
3. Arranca el servidor (solo hace falta Node 18 o superior, sin instalar nada más):
   ```bash
   npm start
   ```
4. Abre http://localhost:3000

Para probar la interfaz sin clave, con resultados de ejemplo:
```bash
npm run demo
```

## Probarla en el móvil

- **En la misma wifi:** abre `http://IP-de-tu-Mac:3000` en el móvil. Para que la cámara se abra
  directamente desde el navegador, algunos móviles exigen HTTPS; para eso, mira la opción siguiente.
- **Publicada en internet:** súbela a un servicio como Render o Railway (servicio web Node,
  comando `npm start`) y añade `PLANTNET_API_KEY` en sus variables de entorno.

## Configuración (`.env`)

| Variable | Para qué sirve | Por defecto |
|---|---|---|
| `PLANTNET_API_KEY` | Tu clave de Pl@ntNet | — |
| `PLANTNET_PROJECT` | Flora para la opción «Todo el mundo» | `all` |
| `PLANTNET_REGION_PROJECT` | Flora para la opción «En el campo» | `k-southwestern-europe` |
| `PLANTNET_LANG` | Idioma de los nombres comunes | `es` |
| `PORT` | Puerto del servidor | `3000` |
| `APP_PASSWORD` | Si se rellena, el navegador pide esta contraseña (el usuario da igual) | vacío |
| `PLANTNET_MOCK` | `1` = resultados de ejemplo sin llamar a la API | `0` |

## Límites y condiciones

- El plan gratuito de Pl@ntNet tiene un cupo diario de identificaciones; la app muestra cuántas te quedan.
- Hasta 5 fotos de la misma planta por consulta.
- Las condiciones de Pl@ntNet piden mostrar que la identificación la hace su API (está en el pie de página).
  Revisa en my.plantnet.org si tu uso es comercial, porque el plan gratuito es para uso no comercial.

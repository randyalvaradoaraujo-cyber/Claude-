# Mapa de ideas

La vista de gráfica de Obsidian, hecha para el **Segundo Cerebro 2** de Notion y puesta en su página de inicio, arriba de *Notes*. Fondo blanco, conexiones azules.

- Cada **punto** es una página de Notion. Su tamaño crece con sus conexiones.
- Cada **línea** sale de algo real en Notion: una relación entre bases, una mención con `@`, un bloque «Enlace a página», un enlace a otra página o una subpágina.
- **Clic** en un punto abre la página en Notion. Clic derecho: abrir o copiar el enlace.
- Rueda o pellizco para acercar, arrastrar el fondo para moverte, arrastrar un punto para soltarlo en otro lugar. Teclas `+`, `-`, flechas y `0` para encuadrar todo.
- El engrane abre **Filtros, Grupos, Mostrar y Fuerzas**, igual que en Obsidian. La varita (o **Animar**) borra el mapa y hace aparecer las páginas una por una, en el orden en que las creaste.

## Cómo funciona

```
Notion ──(API oficial, solo lectura)──> GitHub Actions cada 15 min ──> graph.enc.json cifrado ──> GitHub Pages ──> inserción en Notion
```

1. `scripts/build-graph.mjs` lee con la integración «Mapa de ideas» todas las páginas que ve, sus relaciones, etiquetas, adjuntos y, por dentro, sus menciones y enlaces. Solo vuelve a leer por dentro las páginas que cambiaron.
2. El mapa se **cifra** (AES-GCM de 256 bits) con `GRAPH_KEY`. El repositorio es público, pero los títulos nunca quedan a la vista: la llave solo vive en el secreto de GitHub y al final del enlace insertado en Notion (`#k=...`). Lo que va después de `#` no viaja a ningún servidor.
3. `web/index.html` descifra el mapa en tu navegador y lo dibuja. Busca cambios cada 3 minutos mientras está abierto.

Los registros de GitHub de este repositorio se ven públicamente, así que el script solo escribe cantidades, nunca títulos.

Mientras falten los secretos o GitHub Pages esté apagado, el flujo termina en verde con un aviso y no publica nada, así que GitHub no manda correos de fallo.

## Dos formas de verlo en Notion

| | Bloque HTML (lo que hay hoy) | Inserción del enlace de GitHub Pages |
|---|---|---|
| Qué es | El archivo `mapa-de-ideas.html` subido a Notion, con los datos dentro | Un bloque *Insertar* con `https://randyalvaradoaraujo-cyber.github.io/Claude-/#k=...` |
| Datos | Una foto del momento en que se subió (el pie dice «Datos del …») | Se actualizan solos cada 15 minutos |
| Clic en un punto | Notion no deja abrir pestañas desde un bloque HTML: sale un aviso con «Abrir aquí» y «Copiar enlace» | Abre la página en otra pestaña |
| Requisitos | Ninguno | La configuración de abajo |

Los bloques HTML de Notion no pueden conectarse a internet, por eso el bloque no se actualiza solo. Cuando la configuración esté lista, se cambia el bloque por la inserción del enlace.

## Lo que hay que configurar una sola vez

| Dónde | Qué |
|---|---|
| Notion → Configuración → Conexiones → Desarrollar o administrar integraciones | Crear la integración interna **Mapa de ideas** con permiso solo de *Leer contenido*. Copiar su secreto. |
| Página «Randy - Segundo Cerebro 2» → ••• → Conexiones | Agregar **Mapa de ideas**. Así ve esa página y todo lo que tiene dentro. |
| GitHub → Settings → Secrets and variables → Actions | Secreto `NOTION_TOKEN` con el secreto de la integración, y secreto `GRAPH_KEY` con la llave del mapa. |
| GitHub → Settings → Pages | *Source*: **GitHub Actions**. |
| GitHub → Actions → Mapa de ideas | **Run workflow** para la primera publicación. |

## Ajustes en `config.json`

- `excluirBases`: bases que no aparecen en el mapa (por defecto el Habit Tracker, que tendría un punto por día).
- `excluirPaginas`: títulos exactos de páginas que no quieres ver.
- `propiedadesEtiqueta`: propiedades de selección que se vuelven etiquetas (`#Desarrollo personal`) cuando activas **Etiquetas**.

## Cambiar la llave

Genera una nueva (`node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"`), guárdala en el secreto `GRAPH_KEY`, ejecuta el flujo y cambia el final del enlace insertado en Notion.

## Editar la página

El código está en `src/app.html`. Para volver a armar `web/index.html` con d3-force incluido:

```
npm install d3-dispatch@3 d3-quadtree@3 d3-timer@3 d3-force@3
node mapa-de-ideas/tools/bundle.mjs
```

Para armar el bloque HTML con datos dentro (nunca lo subas al repositorio, porque lleva tus títulos): `node mapa-de-ideas/tools/bundle.mjs --data graph.json --out mapa-de-ideas.html`.

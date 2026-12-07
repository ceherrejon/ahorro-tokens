# ahorro-tokens

Herramienta para **medir y reducir el gasto de tokens de [Claude Code](https://claude.com/claude-code)**. Instala un conjunto de hooks, ajustes nativos y reglas en `CLAUDE.md` que atacan los costos más comunes, y agrega una skill `/ahorro` para consultar el gasto desde cualquier sesión.

Sin dependencias: solo Node.js (el que ya usa Claude Code).

## Qué hace

**Hooks** (un solo `hook.js`, *fail-open*: ante cualquier error no hace nada y Claude Code sigue normal):

| Evento | Efecto |
|---|---|
| `PreToolUse` · Read | Evita releer archivos que no cambiaron; en archivos grandes pide Grep + `offset/limit` primero. |
| `PreToolUse` · Agent | Avisa cuando una sesión lanza demasiados subagentes. |
| `PostToolUse` · Read | Reduce las imágenes grandes antes de que entren al contexto (lado mayor configurable, JPEG); leerla de nuevo la entrega completa. |
| `PostToolUse` · Bash/PowerShell | Resume salidas largas de compilación o pruebas, dejando los errores. |
| `PostToolUse` · capturas del navegador | Tras varias capturas a tamaño completo, sugiere `scale: 0.5`, `zoom` o leer el texto. |
| `UserPromptSubmit` | Alerta cuando el contexto cruza umbrales (150k, 400k tokens). |
| `SessionStart` | Avisa si hooks del proyecto no corren (p. ej. falta Python) y limpia estado viejo. |
| `PreCompact` | Reinicia el registro de lecturas para que tras compactar se pueda releer. |

**Ajustes en `~/.claude/settings.json`:** `autoCompactWindow`, `bashOutputMaxChars`, `skillListingMaxDescChars`, y las familias de skills especializadas (Unity, GSAP, HyperFrames, Vectorlab, Canva) en modo `name-only` salvo en los proyectos que las usan.

**Bloque en `~/.claude/CLAUDE.md`** con reglas de trabajo económico (una tarea por sesión, subagentes acotados, filtrar logs, capturas reducidas, etc.).

**Skill `/ahorro`** para pedir reportes en lenguaje natural.

## Instalación

```bash
git clone https://github.com/ceherrejon/ahorro-tokens.git ~/.claude/ahorro-tokens
node ~/.claude/ahorro-tokens/ahorro.js instalar
```

En Windows (PowerShell):

```powershell
git clone https://github.com/ceherrejon/ahorro-tokens.git "$HOME\.claude\ahorro-tokens"
node "$HOME\.claude\ahorro-tokens\ahorro.js" instalar
```

La carpeta debe quedar en `~/.claude/ahorro-tokens/`. Antes de modificar `settings.json` se guarda un respaldo en `backups/`. Los cambios aplican a las sesiones nuevas.

## Uso

```bash
node ~/.claude/ahorro-tokens/ahorro.js reporte --dias 7      # gasto reciente vs. línea base
node ~/.claude/ahorro-tokens/ahorro.js reporte --guardar-base # fija la línea base actual
node ~/.claude/ahorro-tokens/ahorro.js doctor                 # hooks rotos y configuración aplicada
node ~/.claude/ahorro-tokens/ahorro.js proyectos [--aplicar]  # skills especializadas por proyecto
node ~/.claude/ahorro-tokens/ahorro.js estado | pausar | reanudar
node ~/.claude/ahorro-tokens/ahorro.js desinstalar            # restaura settings, CLAUDE.md y quita la skill
```

O desde Claude Code: `/ahorro`.

## Configuración

Los umbrales están en `~/.claude/ahorro-tokens/config.json` (se crea al instalar con los valores por defecto):

| Clave | Por defecto | Significado |
|---|---|---|
| `readDedupeMinBytes` | 4096 | Tamaño mínimo para bloquear relecturas sin cambios |
| `bigReadBytes` | 100000 | A partir de aquí pide Grep + offset/limit |
| `imageMaxEdge` | 1000 | Lado mayor de las imágenes leídas (0 = desactivado) |
| `imageJpegQuality` | 80 | Calidad JPEG de las imágenes reducidas |
| `logCompressMinChars` | 5000 | Salidas de compilación/pruebas a resumir |
| `contextAlerts` | [150000, 400000] | Umbrales de alerta de contexto |
| `agentAlertFrom` / `agentAlertEvery` | 6 / 5 | Alertas de subagentes |
| `screenshotTipAt` | 3 | Capturas antes del consejo de usar texto |

## Notas

- La reducción de imágenes usa `resize.ps1` (PowerShell + System.Drawing), por lo que solo funciona en Windows; en otros sistemas ese paso falla en silencio y la imagen llega completa.
- Los archivos de estado (`state/`, `logs/`, `baseline.json`, etc.) son locales y están en `.gitignore`.

## Licencia

[MIT](LICENSE)

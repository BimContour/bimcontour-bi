# BimContour BI — project Makefile
# Run `make` or `make help` to list targets. Works from PowerShell/cmd (Git's sh is auto-detected).

.DEFAULT_GOAL := help

# Git for Windows ships the POSIX toolchain (sh, grep, awk, rm) under <git>/usr/bin,
# which is NOT on the Windows PATH. Detect it, put it first on PATH and use its
# sh.exe as the recipe shell.
#
# SHELL must stay a bare command name ("sh.exe", resolved via PATH). A full path with
# a space ("C:/Program Files/Git/usr/bin/sh.exe") cannot be spawned by make on Windows:
# CreateProcess fails, make silently falls back to cmd.exe and every recipe that uses
# grep/rm/awk (help, clean, …) breaks with "Системе не удается найти указанный путь".
GIT_BIN := $(firstword \
	$(wildcard $(subst \,/,$(LOCALAPPDATA))/Programs/Git/usr/bin) \
	$(wildcard C:/Program Files/Git/usr/bin) \
	$(wildcard C:/Program Files (x86)/Git/usr/bin))

# Fallback for custom install locations: derive from wherever `git` itself is.
ifeq ($(OS),Windows_NT)
	ifeq ($(strip $(GIT_BIN)),)
		GIT_BIN := $(patsubst %\cmd\git.exe,%\usr\bin,$(strip $(shell where git 2>NUL)))
	endif
	ifneq ($(strip $(GIT_BIN)),)
		export PATH := $(GIT_BIN);$(PATH)
		SHELL := sh.exe
	else
		$(warning Git for Windows не найден: sh/grep/rm недоступны, цели help/clean не заработают)
	endif
endif

NODE ?= node
PORT ?= 8790
export PORT

# npm is a .cmd/.ps1 shim on Windows, not runnable from Git sh; call npm-cli.js via node instead.
NPM_CLI := $(shell $(NODE) -e "const p=require('path');process.stdout.write(p.join(p.dirname(process.execPath),'node_modules','npm','bin','npm-cli.js'))" 2>/dev/null)
ifeq ($(strip $(NPM_CLI)),)
	NPM := npm
else
	NPM := $(NODE) "$(NPM_CLI)"
endif

MODELS ?=
FORCE ?=
LINES ?= 40
CONFIRM ?=

.PHONY: help setup install build dev dev-web start stop restart restart-stack status token sync test check logs open clean clean-data clean-all

help: ## Список команд
	@echo "BimContour BI — команды (make <target>):"
	@grep -E '^[a-zA-Z_-]+:.*?## ' $(MAKEFILE_LIST) | \
		awk 'BEGIN {FS = ":.*?## "}; {printf "  \033[36m%-12s\033[0m %s\n", $$1, $$2}'

setup: install build check test ## Полная настройка: зависимости, сборка, проверки

install: ## Установить зависимости root и web (без Visual Studio)
	@$(NODE) tools/cli/install_deps.mjs

build: ## Собрать фронтенд в web/dist
	@$(NPM) --prefix web run build

dev: ## Запустить сервер в переднем плане (http://localhost:8790)
	@$(NODE) server/src/index.mjs

dev-web: ## Запустить Vite dev-сервер (http://localhost:5173)
	@$(NPM) --prefix web run dev

start: ## Запустить сервер в фоне (detached) и проверить health
	@$(NODE) tools/cli/server.mjs start

stop: ## Остановить фоновый сервер
	@$(NODE) tools/cli/server.mjs stop

restart: ## Перезапустить фоновый сервер
	@$(NODE) tools/cli/server.mjs restart

restart-stack: ## Перезапустить BimContour Storage и BI, проверить оба сервиса
	@$(NODE) tools/cli/server.mjs restart-stack

status: ## Статус сервера, токена, источников и синхронизированных наборов
	@$(NODE) tools/cli/server.mjs health

token: ## Показать статус токена Tangl (из конфига Revit-плагина)
	@$(NODE) tools/cli/token.mjs

sync: ## Синхронизировать модели Tangl: MODELS="Имя_1 Имя_2" [FORCE=1]
	@$(NODE) tools/cli/sync.mjs $(MODELS) $(if $(FORCE),--force,)

test: ## Юнит- и API-тесты на нейтральных демонстрационных данных (Node.js test runner)
	@$(NODE) --test

check: ## Проверить окружение, обязательные файлы, JSON и синтаксис JS
	@$(NODE) tools/cli/check.mjs

logs: ## Последние строки лога фонового сервера (LINES=200 по умолчанию 40)
	@$(NODE) tools/cli/server.mjs logs --lines $(LINES)

open: ## Открыть приложение в браузере (Windows)
	@powershell -NoProfile -Command "Start-Process 'http://localhost:$(PORT)'"

clean: ## Удалить артефакты сборки и временные файлы
	@rm -rf web/dist .tmp data/ui data/dwh data/server-live.log
	@echo "Removed: web/dist, .tmp, data/ui, data/dwh, data/server-live.log"

clean-data: ## Удалить локальную БД, отчёты и raw-аудит (нужно CONFIRM=1; сервер остановлен)
	@if [ "$(CONFIRM)" != "1" ]; then \
		echo "Будут удалены data/bimcontour-bi.sqlite*, data/raw, data/ref, data/reports и data/server.pid."; \
		echo "Если уверены: make clean-data CONFIRM=1"; \
		exit 1; \
	fi
	@if $(NODE) -e "fetch('http://127.0.0.1:$(PORT)/api/health',{signal:AbortSignal.timeout(2000)}).then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"; then \
		echo "Сервер запущен — сначала выполните: make stop"; \
		exit 1; \
	fi
	@rm -f data/bimcontour-bi.sqlite data/bimcontour-bi.sqlite-shm data/bimcontour-bi.sqlite-wal data/server.pid
	@rm -rf data/raw data/ref data/reports data/dwh
	@echo "Данные удалены. При следующем запуске БД создастся заново с нейтральным демо-сидом."

clean-all: clean clean-data ## clean + clean-data (CONFIRM=1)

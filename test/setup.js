// Loaded before every test file: offline, quiet, and with TypeScript handlers.
process.env.CDS_TYPESCRIPT = 'true'
process.env.LLM_PROVIDER = 'offline'
process.env.NODE_ENV = 'test'
process.env.CDS_LOG_LEVELS_CDS ??= 'warn'
process.env.NODE_NO_WARNINGS ??= '1'

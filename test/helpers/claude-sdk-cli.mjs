// Injected as the entire contents of an isolated executable in offline tests.
export async function scripted() {
  const fs = await import('node:fs')
  const { createInterface } = await import('node:readline')
  const env = process.env
  const dir = env.CLAUDE_CONFIG_DIR
  const args = process.argv.slice(2)
  if (
    !dir.startsWith(env.HOME + '/.relay/claude-interactive/') ||
    env.ANTHROPIC_API_KEY ||
    env.CLAUDE_CODE_OAUTH_TOKEN ||
    env.CODEX_HOME ||
    env.ANTHROPIC_BASE_URL
  )
    process.exit(2)
  const mode = fs.existsSync(dir + '/mode') ? fs.readFileSync(dir + '/mode', 'utf8') : 'out'
  const user = dir.split('/').at(-1)
  const email = (mode === 'changed' ? 'changed' : user) + '@example.invalid'
  const log = (row) => console.log(JSON.stringify(row))
  if (args[0] === '--version') return console.log('2.1.326 (Claude Code)')
  if (args.join(' ') === 'auth login --claudeai') return fs.writeFileSync(dir + '/mode', 'ok')
  if (args.join(' ') === 'auth status' && mode === 'out') {
    process.exitCode = 1
    return log({ loggedIn: false, configDirectory: dir })
  }
  if (args.join(' ') === 'auth status')
    return log({
      loggedIn: true,
      email,
      authMethod: 'claude.ai',
      apiProvider: 'firstParty',
      subscriptionType: mode === 'free' ? 'free' : 'pro',
      configDirectory: dir,
    })
  const cwd = process.cwd()
  fs.appendFileSync(dir + '/launches', JSON.stringify({ args, cwd }) + '\n')
  const session_id = args.find((a) => a.startsWith('--session-id=')).split('=')[1]
  const model = args.find((a) => a.startsWith('--model='))?.split('=')[1]
  const lines = createInterface({ input: process.stdin })
  for await (const line of lines) {
    const msg = JSON.parse(line)
    if (msg.request?.subtype === 'initialize') {
      log({
        type: 'control_response',
        response: {
          subtype: 'success',
          request_id: msg.request_id,
          response: {
            account: {
              email: mode === 'mismatch' ? 'other' : email,
              subscriptionType: 'pro',
              tokenSource: 'claude.ai',
              apiProvider: 'firstParty',
              apiKeySource: mode === 'key' ? 'api' : 'none',
            },
            commands: [],
            models:
              mode === 'removed'
                ? []
                : [
                    { value: 'sonnet', resolvedModel: 'claude-sonnet-4-6' },
                    { value: 'claude-opus-4-6' },
                    { value: 'default' },
                    { value: '--unsafe' },
                    { value: 'claude-opus-4-6' },
                  ],
          },
        },
      })
    } else if (msg.type === 'user') {
      fs.appendFileSync(
        dir + '/calls',
        JSON.stringify({ session_id, model, cwd, content: msg.message.content }) + '\n',
      )
      if (mode === 'hang') continue
      log({
        type: 'system',
        subtype: 'init',
        session_id,
        cwd,
        model,
        apiKeySource: 'none',
        claude_code_version: '2.1.326',
        permissionMode: 'default',
        tools: mode === 'tools' ? ['Bash'] : [],
        mcp_servers: [],
      })
      log({
        type: 'assistant',
        session_id,
        message: { model, content: [{ type: 'text', text: 'hidden intermediate' }] },
      })
      const prompt = JSON.stringify(msg.message.content)
      let result = '703'
      if (prompt.includes('Verify team calculation')) {
        if (prompt.includes('PRIVATE')) process.exit(4)
        if (prompt.includes('Lead this text-only'))
          result = '{"requests":[{"route":1,"goal":"Verify team calculation"}]}'
        if (prompt.includes('Give the final') && prompt.includes('Codex checked 703'))
          result = 'Reviewed by claude'
      }
      log({
        type: 'result',
        subtype: 'success',
        session_id,
        is_error: false,
        num_turns: 1,
        stop_reason: 'end_turn',
        result,
        permission_denials: [],
      })
    }
  }
}

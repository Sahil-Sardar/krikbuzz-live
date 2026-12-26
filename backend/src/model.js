// The schema constrains generation. Callers still validate the content before use.
export function fieldSchema(name, constraints) {
  return {
    type: 'json_schema',
    json_schema: {
      type: 'object',
      properties: { [name]: { type: 'string', ...constraints } },
      required: [name],
      additionalProperties: false,
    },
  }
}

export async function model(ai, system, input, tokens = 5, format, temperature = 0) {
  if (!ai) return ''
  let timeout
  try {
    const result = await Promise.race([
      ai.run('@cf/ibm-granite/granite-4.0-h-micro', {
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: input },
        ],
        max_tokens: tokens,
        temperature,
        ...(format && { response_format: format }),
      }),
      new Promise((resolve) => {
        timeout = setTimeout(resolve, 4200)
      }),
    ])
    const choice = result?.choices?.[0]
    if (choice?.finish_reason === 'length') return ''
    const raw = result?.response ?? choice?.message?.content
    if (!format) return typeof raw === 'string' ? raw.trim() : ''
    // A JSON string avoids spending tokens on object keys and trailing whitespace.
    // Both decoded and serialized lines must still pass the outcome validator.
    if (format.json_schema.type === 'string') {
      if (typeof raw !== 'string') return ''
      const line = raw.trim()
      return line.startsWith('"') ? JSON.parse(line) : line
    }
    const field = format.json_schema.required[0]
    const data = typeof raw === 'string' ? JSON.parse(raw) : raw
    if (!data || Object.keys(data).length !== 1 || typeof data[field] !== 'string') return ''
    return data[field]
  } catch {
    return ''
  } finally {
    clearTimeout(timeout)
  }
}

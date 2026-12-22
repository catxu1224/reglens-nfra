// DeepSeek and Qwen use OpenAI-compatible SSE. Also accept JSON from non-streaming gateways.
export async function readCompletion(response, onDelta) {
  if (!response.headers?.get('content-type')?.includes('text/event-stream')) {
    const result = await response.json();
    return result.choices?.[0]?.message?.content;
  }
  let pending = '', content = '', finished = false;
  for await (const chunk of response.body.pipeThrough(new TextDecoderStream())) {
    pending += chunk;
    const lines = pending.split('\n');
    pending = lines.pop();
    for (const line of lines) {
      if (!line.startsWith('data:')) continue;
      const data = line.slice(5).trim();
      if (!data) continue;
      if (data === '[DONE]') return content;
      const event = JSON.parse(data);
      if (event.error) throw new Error('model_stream_error');
      const choice = event.choices?.[0];
      const token = choice?.delta?.content;
      if (token) {
        content += token;
        onDelta?.(token);
      }
      if (choice?.finish_reason === 'stop') finished = true;
    }
  }
  if (!finished && pending.trim() !== 'data: [DONE]') throw new Error('incomplete_model_stream');
  return content;
}

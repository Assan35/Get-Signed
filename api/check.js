export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Use POST' });
  }

  const { cv, job } = req.body || {};
  if (!cv || !job) {
    return res.status(400).json({ error: 'Missing CV or job' });
  }

  if (!process.env.ANTHROPIC_API_KEY) {
    return res.status(500).json({ error: 'No API key found on the server' });
  }

  const prompt = `You are a friendly, honest careers coach helping a young person with little experience. Compare the CV to the job advert.

Return ONLY valid JSON in this exact shape, with no other text:
{"score": <number 0-100>, "missing": [<up to 5 short strings: skills or keywords the job wants that the CV lacks>], "bullets": [<up to 5 rewritten CV bullet points, based only on things the CV really says, shaped to fit this job>]}

Never invent experience the person does not have.

CV:
${cv}

JOB ADVERT:
${job}`;

  try {
    const response = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': process.env.ANTHROPIC_API_KEY.trim(),
        'anthropic-version': '2023-06-01'
      },
      body: JSON.stringify({
        model: 'claude-sonnet-5',
        max_tokens: 1000,
        messages: [{ role: 'user', content: prompt }]
      })
    });

    const data = await response.json();

    if (!response.ok) {
      return res.status(500).json({ error: 'Anthropic said: ' + (data.error ? data.error.message : response.status) });
    }

   const text = data.content.find(b => b.type === 'text').text;
    const clean = text.replace(/```json|```/g, '').trim();
    return res.status(200).json(JSON.parse(clean));
  } catch (err) {
    return res.status(500).json({ error: 'Code problem: ' + err.message });
  }
}

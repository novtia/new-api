/*
Copyright (C) 2023-2026 QuantumNous

This program is free software: you can redistribute it and/or modify
it under the terms of the GNU Affero General Public License as
published by the Free Software Foundation, either version 3 of the
License, or (at your option) any later version.

This program is distributed in the hope that it will be useful,
but WITHOUT ANY WARRANTY; without even the implied warranty of
MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the
GNU Affero General Public License for more details.

You should have received a copy of the GNU Affero General Public License
along with this program. If not, see <https://www.gnu.org/licenses/>.

For commercial licensing, please contact support@quantumnous.com
*/
import type { EndpointExample, PublicPoolType } from '../types'

export function buildEndpointExamples(
  poolType: PublicPoolType,
  origin: string
): EndpointExample[] {
  if (poolType === 'novelai') {
    return [
      {
        label: 'Generate',
        lines: [
          { key: 'POST ', value: '/ai/generate-image', highlight: true },
          { key: 'Authorization: ', value: 'Bearer nai-...', highlight: false },
          {
            key: 'Accept: ',
            value: 'application/x-zip-compressed',
            highlight: false,
          },
        ],
        raw: `POST ${origin}/ai/generate-image\nAuthorization: Bearer nai-...\nAccept: application/x-zip-compressed`,
      },
      {
        label: 'Payload',
        lines: [
          { key: '', value: '{', highlight: false },
          {
            key: '  "model": ',
            value: '"nai-diffusion-5-full",',
            highlight: true,
          },
          { key: '  "action": ', value: '"generate",', highlight: true },
          {
            key: '  "input": ',
            value: '"1girl, best quality",',
            highlight: true,
          },
          {
            key: '  "parameters": ',
            value: '{ "width": 832, "height": 1216 }',
            highlight: false,
          },
          { key: '', value: '}', highlight: false },
        ],
        raw: '{\n  "model": "nai-diffusion-5-full",\n  "action": "generate",\n  "input": "1girl, best quality",\n  "parameters": {\n    "width": 832,\n    "height": 1216\n  }\n}',
      },
      {
        label: 'Stream',
        lines: [
          { key: 'POST ', value: '/ai/generate-image-stream', highlight: true },
          { key: 'Authorization: ', value: 'Bearer nai-...', highlight: false },
          { key: 'Accept: ', value: 'text/event-stream', highlight: false },
        ],
        raw: `POST ${origin}/ai/generate-image-stream\nAuthorization: Bearer nai-...\nAccept: text/event-stream`,
      },
      {
        label: 'Encode Vibe',
        lines: [
          { key: 'POST ', value: '/ai/encode-vibe', highlight: true },
          { key: 'Authorization: ', value: 'Bearer nai-...', highlight: false },
          {
            key: 'Accept: ',
            value: 'application/octet-stream',
            highlight: false,
          },
        ],
        raw: `POST ${origin}/ai/encode-vibe\nAuthorization: Bearer nai-...\nAccept: application/octet-stream`,
      },
      {
        label: 'Vibe Body',
        lines: [
          { key: '', value: '{', highlight: false },
          {
            key: '  "model": ',
            value: '"nai-diffusion-5-full",',
            highlight: true,
          },
          { key: '  "image": ', value: '"<base64>",', highlight: true },
          { key: '  "information_extracted": ', value: '1.0', highlight: false },
          { key: '', value: '}', highlight: false },
        ],
        raw: '{\n  "model": "nai-diffusion-5-full",\n  "image": "<base64>",\n  "information_extracted": 1.0\n}',
      },
      {
        label: 'Upscale',
        lines: [
          { key: 'POST ', value: '/ai/upscale', highlight: true },
          { key: 'Authorization: ', value: 'Bearer nai-...', highlight: false },
          { key: 'Content-Type: ', value: 'application/json', highlight: false },
        ],
        raw: `POST ${origin}/ai/upscale\nAuthorization: Bearer nai-...\nContent-Type: application/json`,
      },
      {
        label: 'Sub',
        lines: [
          { key: 'GET ', value: '/user/subscription', highlight: true },
          { key: 'Authorization: ', value: 'Bearer nai-...', highlight: false },
          {
            key: '# ',
            value: 'Anlas / Opus subscription passthrough',
            highlight: false,
          },
        ],
        raw: `GET ${origin}/user/subscription\nAuthorization: Bearer nai-...`,
      },
    ]
  }

  const llmBase = `${origin}/v1`
  return [
    {
      label: 'Chat',
      lines: [
        { key: 'POST ', value: '/v1/chat/completions', highlight: true },
        { key: 'Authorization: ', value: 'Bearer sk-...', highlight: false },
        { key: 'Content-Type: ', value: 'application/json', highlight: false },
      ],
      raw: `POST ${llmBase}/chat/completions\nAuthorization: Bearer sk-...\nContent-Type: application/json`,
    },
    {
      label: 'Claude',
      lines: [
        { key: 'POST ', value: '/v1/messages', highlight: true },
        { key: 'Authorization: ', value: 'Bearer sk-...', highlight: false },
        { key: 'Content-Type: ', value: 'application/json', highlight: false },
      ],
      raw: `POST ${llmBase}/messages\nAuthorization: Bearer sk-...\nContent-Type: application/json`,
    },
    {
      label: 'cURL',
      lines: [
        { key: 'curl ', value: `${llmBase}/chat/completions \\`, highlight: true },
        {
          key: '  -H ',
          value: '"Authorization: Bearer sk-..." \\',
          highlight: false,
        },
        {
          key: '  -H ',
          value: '"Content-Type: application/json" \\',
          highlight: false,
        },
        {
          key: '  -d ',
          value:
            '\'{"model":"...","messages":[{"role":"user","content":"Hi"}]}\'',
          highlight: false,
        },
      ],
      raw: `curl ${llmBase}/chat/completions \\\n  -H "Authorization: Bearer sk-..." \\\n  -H "Content-Type: application/json" \\\n  -d '{"model":"...","messages":[{"role":"user","content":"Hi"}]}'`,
    },
  ]
}

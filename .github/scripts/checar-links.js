// Roda 1x/dia: visita o link de cada oferta publicada e remove as que derem claramente
// "pagina nao existe" (404/410). Nao tenta confirmar se o preco mudou ou se a promocao
// acabou — scraping de preco real ja travou antes (ver historico.md, item do Mercado
// Livre em 2026-07-13, 403 do proxy de saida) e um falso positivo apagaria oferta boa.
// Por isso: so apaga em sinal inequivoco de link morto; erro de rede/bloqueio so loga.
const fs = require('fs');
const path = require('path');
const cheerio = require('cheerio');

const REPO = path.resolve(__dirname, '..', '..');
const INDEX_PATH = path.join(REPO, 'index.html');
const HISTORICO_PATH = path.join(REPO, 'historico.md');

const TIMEOUT_MS = 15000;
const USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36';

function hoje() {
  return new Date().toISOString().slice(0, 10);
}

function logHistorico(msg) {
  const atual = fs.readFileSync(HISTORICO_PATH, 'utf8');
  const entrada = `\n- ${hoje()}: ${msg}\n`;
  fs.writeFileSync(HISTORICO_PATH, atual.replace(/# Histórico\r?\n/, m => m + entrada));
}

// "R$ 1.234,56" -> 1234.56 (null se nao der pra ler)
function numPreco(txt) {
  const limpo = String(txt || '').replace(/[^\d,.]/g, '');
  if (!limpo) return null;
  const n = parseFloat(limpo.replace(/\./g, '').replace(',', '.'));
  return isNaN(n) ? null : n;
}

// So pra Amazon (unica loja que responde sem bloqueio pra pedido simples — ver
// processar-fila.js/enriquecerAmazon). Busca o preco dentro de uma janela logo depois do
// titulo do produto, nunca a pagina inteira — testado: pegar o 1o "a-offscreen" solto da
// pagina as vezes acerta o preco de um produto recomendado no rodape, nao do produto certo.
function extrairPrecoAmazon(html) {
  const tIdx = html.indexOf('id="productTitle"');
  if (tIdx === -1) return null;
  const janela = html.slice(tIdx, tIdx + 40000);
  const m = janela.match(/class="a-offscreen">(R\$\s?[\d.,]+)</);
  return m ? numPreco(m[1]) : null;
}

// Devolve 'morto' (apaga), 'vivo' (mantem), 'subiu' (apaga, preco maior que o anunciado)
// ou 'inconclusivo' (mantem, so avisa).
async function checarLink(link, precoAnunciado) {
  let html;
  try {
    const resp = await fetch(link, {
      method: 'GET',
      redirect: 'follow',
      headers: { 'user-agent': USER_AGENT, 'accept-language': 'pt-BR,pt;q=0.9' },
      signal: AbortSignal.timeout(TIMEOUT_MS)
    });
    if (resp.status === 404 || resp.status === 410) return { status: 'morto' };
    if (!resp.ok) return { status: 'inconclusivo' }; // 403/429/5xx etc. — bloqueio, nao prova que a oferta acabou
    html = await resp.text();
  } catch (e) {
    return { status: 'inconclusivo' }; // timeout, DNS, rede — nunca apaga por erro de infraestrutura
  }

  // Checagem de preco: so pra link da Amazon, so se o card tinha um preco anunciado pra
  // comparar. Mercado Livre e Shopee bloqueiam o pedido antes disso (checarLink ja retornou).
  if (/amazon\.com\.br/.test(link) && precoAnunciado !== null) {
    const precoAtual = extrairPrecoAmazon(html);
    if (precoAtual !== null) {
      // Tolerancia de 5% pra nao disparar por arredondamento/variacao de centavos.
      if (precoAtual > precoAnunciado * 1.05) {
        return { status: 'subiu', precoAtual };
      }
    }
  }
  return { status: 'vivo' };
}

async function main() {
  const $ = cheerio.load(fs.readFileSync(INDEX_PATH, 'utf8'), { decodeEntities: false });
  const $grid = $('#grid');
  const cards = $grid.find('.card[data-link]').toArray();

  if (!cards.length) {
    console.log('Nenhuma oferta publicada pra checar.');
    return;
  }

  const mortos = [];
  const subiram = [];
  const inconclusivos = [];

  for (const el of cards) {
    const $el = $(el);
    const link = $el.attr('data-link');
    const titulo = $el.find('h3').first().text() || link;
    const precoAnunciado = numPreco($el.find('.price').first().text());
    const { status, precoAtual } = await checarLink(link, precoAnunciado);
    console.log(`${status.toUpperCase()}: ${titulo} (${link})` + (precoAtual ? ` — preco atual R$ ${precoAtual}` : ''));
    if (status === 'morto') {
      mortos.push(titulo);
      $el.remove();
    } else if (status === 'subiu') {
      subiram.push(`${titulo} (era R$ ${precoAnunciado}, agora R$ ${precoAtual})`);
      $el.remove();
    } else if (status === 'inconclusivo') {
      inconclusivos.push(titulo);
    }
    // Espaca as checagens pra nao parecer um ataque de requisicoes nos sites.
    await new Promise(r => setTimeout(r, 3000));
  }

  if (!mortos.length && !subiram.length) {
    console.log('Nenhum link morto ou com preco maior que o anunciado.' + (inconclusivos.length ? ` ${inconclusivos.length} inconclusivo(s) (bloqueio/timeout) — mantidos.` : ''));
    return;
  }

  fs.writeFileSync(INDEX_PATH, $.html());
  const partes = [];
  if (mortos.length) partes.push(`removido(s) ${mortos.length} com link morto (404): ${mortos.join(', ')}`);
  if (subiram.length) partes.push(`removido(s) ${subiram.length} com preco maior que o anunciado (só checado na Amazon): ${subiram.join(', ')}`);
  if (inconclusivos.length) partes.push(`${inconclusivos.length} inconclusivo(s) (bloqueio/timeout, mantido(s) pra evitar falso positivo): ${inconclusivos.join(', ')}`);
  logHistorico(`checagem diária de ofertas: ${partes.join('. ')}.`);
}

main().catch(e => {
  console.error('Falha ao checar links:', e);
  process.exit(1);
});

/**
 * Arquivo: protocolo.js
 * Descrição: Especificação centralizada do protocolo de mensagens JSON trocadas
 *            entre cliente e servidor via WebSocket, incluindo constantes,
 *            códigos de erro, autenticação, desafios, suporte à reconexão por token de sessão e
 *            funções de sanitização e decodificação.
 * Autor: Pedro Borges de Araujo (RA: 2614960)
 * Data de criação: 10/12/2026
 * Data de atualização: 12/12/2026
 */

const TAMANHO_MAXIMO_NOME = 20;
const TAMANHO_MAXIMO_CHAT = 200;
const TAMANHO_MAXIMO_TOKEN = 64;

/** Tipos de mensagens enviadas do cliente para o servidor (C -> S). */
const TIPOS_CLIENTE = Object.freeze({
  ENTRAR_FILA: 'entrar_fila',
  CADASTRAR: 'cadastrar',
  LOGIN: 'login',
  DESAFIAR: 'desafiar',
  ACEITAR_DESAFIO: 'aceitar_desafio',
  RECUSAR_DESAFIO: 'recusar_desafio',
  JOGADA: 'jogada',
  CHAT: 'chat',
  REVANCHE: 'revanche',
  RECONECTAR: 'reconectar',
  SAIR_PARTIDA: 'sair_partida',
});

/** Tipos de mensagens enviadas do servidor para o cliente (S -> C). */
const TIPOS_SERVIDOR = Object.freeze({
  AGUARDANDO_FILA: 'aguardando_fila',
  AUTENTICADO: 'autenticado',
  LOBBY: 'lobby',
  DESAFIO_RECEBIDO: 'desafio_recebido',
  DESAFIO_CANCELADO: 'desafio_cancelado',
  DESAFIO_RECUSADO: 'desafio_recusado',
  ESTADO_PARTIDA: 'estado_partida',
  CHAT: 'chat',
  REVANCHE_SOLICITADA: 'revanche_solicitada',
  ADVERSARIO_DESCONECTADO: 'adversario_desconectado',
  ADVERSARIO_RECONECTADO: 'adversario_reconectado',
  ADVERSARIO_SAIU: 'adversario_saiu',
  SESSAO_EXPIRADA: 'sessao_expirada',
  ERRO: 'erro',
});

/** Códigos padronizados de erro retornados pelo servidor. */
const CODIGOS_ERRO = Object.freeze({
  JSON_INVALIDO: 'JSON_INVALIDO',
  TIPO_DESCONHECIDO: 'TIPO_DESCONHECIDO',
  JA_EM_PARTIDA: 'JA_EM_PARTIDA',
  SEM_PARTIDA: 'SEM_PARTIDA',
  FORA_DA_VEZ: 'FORA_DA_VEZ',
  JOGADA_INVALIDA: 'JOGADA_INVALIDA',
  PARTIDA_ENCERRADA: 'PARTIDA_ENCERRADA',
  PARTIDA_EM_ANDAMENTO: 'PARTIDA_EM_ANDAMENTO',
  NAO_AUTENTICADO: 'NAO_AUTENTICADO',
  CREDENCIAIS_INVALIDAS: 'CREDENCIAIS_INVALIDAS',
  USUARIO_EXISTENTE: 'USUARIO_EXISTENTE',
  DADOS_INVALIDOS: 'DADOS_INVALIDOS',
  JA_CONECTADO: 'JA_CONECTADO',
  JOGADOR_INDISPONIVEL: 'JOGADOR_INDISPONIVEL',
  MENSAGEM_VAZIA: 'MENSAGEM_VAZIA',
});

/**
 * Limpa e limita o apelido informado pelo jogador.
 * @param {unknown} nomeBruto - Valor recebido do cliente para o apelido.
 * @returns {string} Apelido normalizado ou 'Anônimo' caso vazio.
 */
function sanitizarNome(nomeBruto) {
  const texto = String(nomeBruto ?? '').trim().slice(0, TAMANHO_MAXIMO_NOME);
  return texto || 'Anônimo';
}

/**
 * Limpa e limita o texto de uma mensagem de chat.
 * @param {unknown} textoBruto - Texto recebido do cliente.
 * @returns {string} Texto normalizado com no máximo TAMANHO_MAXIMO_CHAT caracteres.
 */
function sanitizarTextoChat(textoBruto) {
  return String(textoBruto ?? '').trim().slice(0, TAMANHO_MAXIMO_CHAT);
}

/**
 * Normaliza um token de sessão utilizado para reconexão automática à partida.
 * @param {unknown} tokenBruto - Token recebido do cliente.
 * @returns {string} Token alfanumérico/hexadecimal sanitizado.
 */
function sanitizarTokenSessao(tokenBruto) {
  return String(tokenBruto ?? '')
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, '')
    .slice(0, TAMANHO_MAXIMO_TOKEN);
}

/**
 * Converte os bytes brutos recebidos no WebSocket em um objeto de protocolo válido.
 * @param {Buffer | string} dadosBrutos - Carga recebida no evento 'message'.
 * @returns {object | null} Objeto decodificado contendo campo "tipo" (string) ou null se inválido.
 */
function decodificarMensagem(dadosBrutos) {
  try {
    const objeto = JSON.parse(String(dadosBrutos));
    if (!objeto || typeof objeto !== 'object' || typeof objeto.tipo !== 'string') {
      return null;
    }
    return objeto;
  } catch {
    return null;
  }
}

/**
 * Constrói uma mensagem padronizada de erro no formato do protocolo.
 * @param {string} codigo - Código constante definido em CODIGOS_ERRO.
 * @param {string} mensagem - Descrição legível do erro para o usuário.
 * @returns {{ tipo: string, codigo: string, mensagem: string }} Objeto pronto para envio.
 */
function criarMensagemErro(codigo, mensagem) {
  return {
    tipo: TIPOS_SERVIDOR.ERRO,
    codigo,
    mensagem,
  };
}

module.exports = {
  TAMANHO_MAXIMO_NOME,
  TAMANHO_MAXIMO_CHAT,
  TAMANHO_MAXIMO_TOKEN,
  TIPOS_CLIENTE,
  TIPOS_SERVIDOR,
  CODIGOS_ERRO,
  sanitizarNome,
  sanitizarTextoChat,
  sanitizarTokenSessao,
  decodificarMensagem,
  criarMensagemErro,
};

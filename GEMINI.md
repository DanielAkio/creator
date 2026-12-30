---
description: Priorizar bibliotecas estáveis e consolidadas de mercado, e evoluir o código diretamente para novas features sem manter retrocompatibilidade legada.
---

# Diretrizes de Arquitetura e Bibliotecas do Projeto

1. **Não reinventar a roda:** Sempre que existir uma biblioteca estável, amplamente adotada, bem mantida e gratuita que resolva um problema de forma mais limpa, segura ou rápida (ex.: UI, manipulação de mídia, IA, parsing, áudio, validações), **prefira usá-la** em vez de implementar tudo do zero.
2. **Melhor ferramenta para cada camada:** Não force uma única linguagem para todo o sistema — mantenha cada responsabilidade na stack mais consolidada para ela (ex.: React/TypeScript na UI, Rust/Tauri no shell desktop e orquestração nativa, FFmpeg/FFprobe em mídia/áudio, Python em IA/ML).
3. **Verificação antes de adicionar:** Antes de instalar ou fixar qualquer nova biblioteca, confirme na internet sua última versão estável e a compatibilidade com o runtime, sistema operacional (Windows `win_amd64`), GPU e dependências transitivas (conforme a regra global).
4. **Simplicidade prática:** Evite adicionar dependências desnecessárias para tarefas triviais de poucas linhas, mas adote bibliotecas consolidadas sempre que elas reduzirem complexidade, bugs ou esforço de manutenção.
5. **Sem retrocompatibilidade com features passadas:** Ao criar uma nova funcionalidade ou modificar/substituir uma existente, implemente diretamente o novo comportamento de forma limpa e remova o código/estrutura antiga — não adicione `if`s, fallbacks ou camadas de compatibilidade para manter features passadas funcionando, salvo se explicitamente solicitado.

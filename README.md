# Ultima provincia rimasta

**Gioca su https://province.luis.al**

Ogni giorno ognuno vota in segreto **una provincia da eliminare** oppure **fermarsi**.
A mezzanotte (ora italiana) arriva la rivelazione:

- se i voti "Fermiamoci" superano quelli per andare avanti → il gioco finisce, le province rimaste si salvano;
- altrimenti la provincia più votata sparisce dalla mappa e al suo posto resta il mare;
- se nessuno ferma il gioco, si va avanti fino all'ultima provincia rimasta (110 province: al massimo circa 3 mesi e mezzo).

Il pareggio tra "avanti" e "fermiamoci" fa andare avanti. Il pareggio tra province si risolve con un sorteggio deterministico (hash della data).
Se in un giorno non vota nessuno, nessuna provincia viene eliminata. Si può cambiare voto fino a mezzanotte.

## In locale

Serve solo Node 18 o più recente: nessuna dipendenza a runtime.

```bash
npm start
```

Poi apri http://127.0.0.1:8447

## Pubblicazione (luis.al)

Gira come gli altri giochi di luis.al: un servizio systemd su `127.0.0.1:8447` dietro il tunnel Cloudflare.
Il vecchio indirizzo comuni.luis.al resta nel tunnel e rimanda (301) a province.luis.al.

- Prima installazione: `sudo deploy/install.sh` (crea `/opt/comuni`, il servizio `comuni` e la regola del tunnel), poi
  `cloudflared tunnel route dns 08699f4d-500e-4e17-8155-4dd19fa9f944 province.luis.al`
- Aggiornamenti: `deploy/publish.sh` (nessun riavvio per `public/`; se cambia `server.js`: `sudo systemctl restart comuni`)
- Log: `journalctl -u comuni -f`
- Stato della partita: `/opt/comuni/data/state.json` (cancellarlo fa ripartire da zero; se cambia l'insieme dei territori, il server salva il vecchio stato come `.bak` e ricomincia)

## Variabili d'ambiente

In produzione stanno in `deploy/comuni.service` e in `/opt/comuni/.env`.

| Variabile | Default | Uso |
|---|---|---|
| `PORT` / `HOST` | `8447` / `127.0.0.1` | dove ascolta il server |
| `DATA_DIR` | `./data` | dove viene salvato `state.json` |
| `MAX_PER_IP` | `5` | votanti distinti al giorno per la stessa connessione |
| `TRUST_PROXY` | – | `1` dietro Cloudflare, per leggere l'IP reale |
| `PUBLIC_URL` | `https://province.luis.al` | indirizzo pubblico; gli altri `*.luis.al` vengono rimandati qui |
| `IP_HASH_SALT` | `ultimo-comune` | sale per l'hash degli IP (non si salvano IP in chiaro) |
| `ADMIN_TOKEN` | – | abilita `POST /api/admin/reveal`, che forza la rivelazione (per test) |

## Dati

Confini delle 110 province da [openpolis/geojson-italy](https://github.com/openpolis/geojson-italy) (fonte ISTAT, licenza CC BY 4.0; per la Sardegna le 8 province del riordino recente), ridotti a codice ISTAT, nome, sigla e regione (`public/province.json`, `names.json`).
Mappa con [D3](https://d3js.org) e [topojson-client](https://github.com/topojson/topojson-client) (ISC), inclusi in `public/vendor/`.

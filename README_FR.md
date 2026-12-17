# srv-console

**Une console de supervision légère, suffisante pour un serveur domestique. Elle montre l'essentiel, sans rien de plus.**

Une page d'état pour un serveur Linux que tu héberges toi-même, à la maison ou dans un placard. Charge, mémoire et température, disques et leur santé SMART, conteneurs Docker, les services qui comptent pour toi, expiration des certificats, mises à jour en attente, et surtout : est-ce que la sauvegarde de cette nuit a vraiment tourné. Si tu l'autorises, elle peut aussi redémarrer un conteneur ou la machine entière.

Ce n'est ni Prometheus ni Zabbix, et elle n'essaie pas de l'être. Pas d'agent, pas de base de métriques à faire tourner : une petite application PHP et un timer systemd, sans framework, rien chargé depuis internet.

![srv-console, thème sombre](screenshots/dashboard-fr.png)

<p>
  <img src="screenshots/dashboard-light.png" width="64%" alt="Thème clair">
  <img src="screenshots/dashboard-mobile.png" width="24%" alt="Sur un téléphone">
</p>

Toutes les captures utilisent des données inventées, voir [Essayer sans serveur](#essayer-sans-serveur).

## Ce qu'elle affiche

- **Six tuiles en haut** : charge CPU, mémoire, température du CPU, services, dernier backup, mises à jour en attente. Les trois premières portent une courbe des deux dernières heures et s'actualisent toutes les cinq secondes. Si tu l'autorises, la tuile des mises à jour peut appliquer elle-même les mises à jour système, avec un retour arrière.
- **Un graphique sur 24 heures** du CPU, de la mémoire et de la température, un point par minute.
- **Toutes les alertes dans un seul bandeau** : un service qui ne répond pas, un conteneur qui échoue à son contrôle de santé, un disque presque plein, un SMART en échec, un backup en échec ou trop ancien, un certificat qui va expirer, des mises à jour de sécurité en attente, une mise à jour système qui a mal tourné, un CPU brûlant, un collecteur arrêté. Les seuils se règlent dans la config.
- **Les conteneurs Docker** avec état, santé, durée de fonctionnement, version, CPU et mémoire.
- **Les disques** : espace utilisé par point de montage, et statut SMART de chaque disque avec température et usure. Un disque en veille reste en veille. Avec les actions activées, un bouton SMART sur chaque disque ouvre son rapport complet et peut lancer un test court.
- **Le réseau** : débit actuel par interface et courbe du débit reçu sur 24 heures.
- **Les services** : des tests TCP que tu listes toi-même, avec un lien « ouvrir » et, si tu l'actives, un bouton de redémarrage.
- **Un journal** des évènements récents et des alertes en cours, dans une seule liste défilante.
- **Certificats et connexions** : dates d'expiration Let's Encrypt et dernières connexions.
- Français et anglais (choisis d'après le navigateur, modifiables dans l'en-tête), sombre par défaut, clair et « suivre mon système » en option, lisible sur téléphone.

Tout ce qui demande une commande (Docker, `df`, `smartctl`, `last`, apt) est fait par un collecteur séparé, jamais par la page web. Cette séparation est le choix de conception principal, expliqué plus bas.

## Fonctionnement

```
navigateur --> api/state.php --> lit /proc, /sys et /var/lib/srv-console/status.json
                                                    ^
timer systemd, chaque minute --> srv-console-collect (root) --> docker, df, smartctl, last, certificats, apt

navigateur --> api/action.php --> sudo --> srv-console-action (root) --> docker restart / systemctl / smartctl
                                                                    --> systemd-run srv-console-apt (apt upgrade)
```

Le serveur web tourne sous un utilisateur sans privilèges, qui ne peut pas parler à Docker, lire les données SMART ni lister les connexions, et c'est très bien comme ça. Un petit collecteur tourne donc en root une fois par minute, rassemble tout ça et écrit des fichiers JSON. La page se contente de les lire, plus quelques infos de `/proc` et `/sys` lisibles par tout le monde. Les requêtes restent rapides, et un bug dans la page, ou une page exposée par erreur, ne peut lancer aucune commande.

Le seul sens inverse, ce sont les boutons facultatifs (redémarrage, reboot, SMART, mises à jour système), via un assistant root qui revérifie chaque demande, voir [Actions](#actions-redémarrage-et-reboot).

## Prérequis

- Linux avec systemd. Construite et utilisée sur Ubuntu 24.04 avec Apache 2.4 et PHP 8.3. Debian et les autres versions d'Ubuntu devraient marcher, le reste n'est pas testé.
- PHP 8.1 ou plus récent, à la fois en ligne de commande (pour le collecteur) et pour ton serveur web (mod_php ou php-fpm). L'extension `openssl` n'est nécessaire que pour la carte des certificats.
- Apache ou nginx. Des exemples de configuration sont dans `deploy/`.
- Facultatif. Chacun de ces éléments n'ajoute une carte que s'il est présent : Docker, `smartmontools`, certbot (certificats), `update-notifier-common` (le nombre de mises à jour en attente, Ubuntu), et la commande `last` (connexions).

## Essayer sans serveur

Pas besoin d'une machine Linux pour la voir. Avec PHP installé :

```
git clone https://github.com/BriKKou/srv-console.git
cd srv-console
SRV_CONSOLE_DEMO=1 php -S 127.0.0.1:8080 -t public
```

Ouvre http://127.0.0.1:8080. La démo sert un serveur inventé appelé « atlas », d'où viennent les captures. Sous Windows, définis d'abord la variable : `$env:SRV_CONSOLE_DEMO=1` dans PowerShell, ou `set SRV_CONSOLE_DEMO=1` dans cmd.

## Installation

Sur le serveur, en root ou avec sudo.

**1. Mets le code dans /opt et fais-en la propriété de root.**

```
git clone https://github.com/BriKKou/srv-console.git /opt/srv-console
chown -R root:root /opt/srv-console
chmod 755 /opt/srv-console/bin/*
```

La propriété compte plus qu'il n'y paraît. Les deux scripts de `bin/` tournent en root et chargent des fichiers PHP depuis `src/`. Si ton utilisateur web pouvait écrire là, il pourrait faire exécuter n'importe quoi par root. Garde tout l'arbre à root, modifiable par personne d'autre.

**2. Crée ta configuration.**

```
install -d /etc/srv-console
cp /opt/srv-console/config/config.example.php /etc/srv-console/config.php
```

Modifie-la. Chaque option est commentée, et tout ce que tu laisses de côté garde sa valeur par défaut : une config peut tenir en cinq lignes. Voir [Configuration](#configuration).

**3. Lance le collecteur.**

```
cp /opt/srv-console/deploy/srv-console-collect.{service,timer} /etc/systemd/system/
systemctl daemon-reload
systemctl enable --now srv-console-collect.timer
```

Laisse-lui une minute, puis vérifie que `/var/lib/srv-console/status.json` existe. Sinon, `journalctl -u srv-console-collect` dit pourquoi.

**4. Sers `public/`.**

Pars de `deploy/apache.conf` ou `deploy/nginx.conf`. Dans les deux cas, protège-la par une authentification HTTP ou restreins-la à ton réseau local : la page n'a pas de connexion propre. Lis [Sécurité](#sécurité) avant de l'exposer au-delà de ton réseau.

**5. Facultatif : active les boutons de redémarrage.** Voir [Actions](#actions-redémarrage-et-reboot).

## Configuration

La configuration est un fichier PHP qui renvoie un tableau. `config/config.example.php` documente chaque option. Voici celles que tu toucheras en premier :

| Clé | Ce qu'elle fait |
|---|---|
| `title` | Nom affiché dans la barre latérale et l'onglet |
| `language` | `auto` (navigateur, avec un sélecteur dans l'en-tête), `en` ou `fr` |
| `refresh` | Secondes entre deux actualisations de la page, 15 par défaut |
| `refresh_fast` | Secondes entre deux actualisations rapides du CPU, de la mémoire et du réseau seuls, 5 par défaut (0 la désactive) |
| `services` | Les tests TCP, chacun avec un `name`, un `port` et en option une `url`, un `container` ou une `unit` |
| `actions` | Boutons de redémarrage, de reboot et SMART, tous désactivés par défaut |
| `disks.labels` | Des noms plus parlants pour les points de montage |
| `disks.ignore` | Points de montage à masquer (`/boot/efi` et les montages internes de Docker sont déjà masqués) |
| `smart.exclude` | Disques que le collecteur laisse tranquilles |
| `backup.status_file` | Chemin du fichier qu'écrit ton job de backup |
| `images.status_file` | Chemin du fichier qu'écrit ton job de mise à jour des images Docker |
| `thresholds` | Quand les alertes de disque et de température passent à l'orange et au rouge |

Quelques options lisent aussi l'environnement, surtout pour les tests : `SRV_CONSOLE_CONFIG` (chemin de la config), `SRV_CONSOLE_DATA_DIR` et `SRV_CONSOLE_DEMO=1`. L'assistant root les ignore volontairement.

### Collecteur

`srv-console-collect` tourne en root chaque minute et écrit deux fichiers dans `data_dir` (`/var/lib/srv-console` par défaut) : `status.json` avec le dernier instantané, et `history.json` avec les 24 dernières heures, un point par minute. SMART et le nombre de mises à jour en attente sont rafraîchis toutes les dix minutes à la place. Si le collecteur s'arrête plus de cinq minutes, la page le signale.

Pour SMART, le collecteur demande les disques à `smartctl --scan` et essaie plusieurs types de périphérique sur chacun, parce que le scan annonce parfois un disque SATA comme du simple SCSI, ce qui cache sa santé. Les disques en veille ne sont pas réveillés. Certains vieux disques se comportent mal quand on les interroge : mets-les dans `smart.exclude`, qui compare le chemin du périphérique, les noms de `/dev/disk/by-id` et le modèle. Certains boîtiers USB ne sont pas lisibles du tout ; si tu connais le bon type `-d`, liste le disque dans `smart.devices`. Exclus-les aussi si le disque doit se mettre en veille : pour certains boîtiers, même une requête qui échoue compte comme de l'activité, et une interrogation toutes les dix minutes suffit à le garder éveillé.

### Actions (redémarrage et reboot)

Désactivées par défaut. Une fois activées, un bouton de redémarrage apparaît à côté de chaque conteneur et de chaque service que tu as relié à un `container` ou une `unit`, plus un bouton de reboot facultatif dans l'en-tête.

```php
'actions' => [
    'enabled'    => true,
    'containers' => ['wiki', 'gitea'],   // ou 'all'
    'units'      => ['nginx'],
    'reboot'     => false,
],
```

Ça fonctionne en trois couches. La page envoie un POST avec un en-tête personnalisé, qu'un autre site web ne peut pas envoyer. Le point d'entrée vérifie la demande d'après ta config et d'après les conteneurs que le collecteur a vus. Puis il lance `sudo srv-console-action`, un script root qui ne lit que `/etc/srv-console/config.php`, revérifie tout d'après ce qui existe à l'instant, et seulement alors lance `docker restart` ou `systemctl`. Chaque demande, acceptée ou refusée, va dans le journal système : `journalctl -t srv-console-action`.

Pour que sudo l'autorise, installe la règle de `deploy/sudoers` (change le nom d'utilisateur si ton serveur web ne tourne pas sous `www-data`) :

```
install -m 440 /opt/srv-console/deploy/sudoers /etc/sudoers.d/srv-console
visudo -cf /etc/sudoers.d/srv-console
```

Chaque bouton demande une confirmation dans une petite fenêtre de la page (pas de pop-up du navigateur) ; celui de reboot demande en plus de taper REBOOT. Après un redémarrage ou une mise à jour, la ligne affiche « en cours… » jusqu'à ce que le nouvel état arrive, et après un reboot une fenêtre suit le serveur jusqu'à ce qu'il réponde de nouveau.

Avec les actions activées, chaque ligne de disque a aussi un bouton SMART (désactivable seul avec `'smart' => false` dans `actions`). Il ouvre une fenêtre sur le disque physique derrière ce point de montage, trouvé via sysfs (un volume LVM ou une grappe RAID affiche un bouton par disque) : santé, température, temps de fonctionnement, secteurs réalloués et en attente, erreurs de liaison, usure NVMe, dernier autotest et tous les attributs. Un second bouton lance un test court (`smartctl -t short`, environ deux minutes) ; la fenêtre le suit et affiche le résultat. Contrairement au collecteur, le bouton réveille un disque en veille, puisque tu l'as demandé, et il lit aussi les disques listés dans `smart.exclude`, en le signalant. Quand le boîtier ne transmet pas le SMART, il essaie la variante `sat,12` avant de dire qu'il ne peut pas. Le script root n'accepte qu'un nom de disque entier (`sda`, `nvme0n1`…) présent sur la machine.

Le compromis, sans détour : quiconque peut ouvrir la page peut redémarrer ce que tu as autorisé. C'est pourquoi la page doit être derrière une connexion ou sur ton réseau local avant d'activer ça.

### Statut du backup

La tuile de backup ne lance pas de sauvegarde et se moque de l'outil que tu utilises. Elle lit un petit fichier JSON que ton job de backup écrit quand il termine :

```json
{
  "ok": true,
  "last_run": "2026-10-31T03:30:12+00:00",
  "last_success": "2026-10-31T03:30:12+00:00",
  "detail": "nightly, 12 GB added"
}
```

`ok` dit comment s'est passé le dernier passage. `last_run` et `last_success` sont des dates ISO 8601, et `last_success` vaut `last_run` par défaut quand `ok` est vrai. `detail` est un texte facultatif affiché sous la tuile, 200 caractères au maximum. Pointe `backup.status_file` vers ce fichier.

Depuis un script shell, à la fin du job :

```sh
status=/var/lib/backup/status.json
now=$(date -Is)
printf '{"ok": true, "last_run": "%s", "last_success": "%s", "detail": "%s"}\n' "$now" "$now" "12 GB added" > "$status.tmp"
mv "$status.tmp" "$status"
```

Écris sous un nom temporaire puis renomme, pour que le collecteur ne lise jamais un fichier à moitié écrit. En cas d'échec, écris `"ok": false` et mets la raison dans `detail` (sans guillemets ni retours à la ligne, sauf si tu les échappes) : elle apparaît dans l'alerte. La page lève aussi un avertissement quand le fichier est absent, et un autre quand le dernier succès date de plus de `backup.max_age_hours`, 48 par défaut.

### Mises à jour des images Docker

Même principe pour les images : la page ne télécharge rien, elle lit un fichier JSON écrit par ton propre job de mise à jour.

```json
{
  "ok": true,
  "last_run": "2026-10-31T04:00:05+00:00",
  "available": ["wiki", "files-db"],
  "updated": ["media"],
  "detail": ""
}
```

`available` liste les conteneurs dont une image plus récente attend que tu l'appliques : ils portent un badge « MAJ dispo » dans la liste des services et le tableau des conteneurs, et la tuile des mises à jour les compte. Quand les actions sont activées et que le conteneur figure dans `actions.containers`, le badge devient un bouton : après confirmation, le helper root recrée ce seul service Docker Compose sur l'image déjà téléchargée (`docker compose up -d --no-deps`, projet lu dans les labels du conteneur), supprime l'ancienne image sans tag et rafraîchit l'instantané. Le badge disparaît aussi de lui-même si tu mets le conteneur à jour autrement. `updated` liste les conteneurs que ton job a mis à jour à son dernier passage, affichés dans le journal. Les deux contiennent des noms de conteneurs. `ok` et `detail` fonctionnent comme pour le backup : `"ok": false` lève une alerte avec `detail`, et un fichier absent lève un avertissement. Pointe `images.status_file` vers ce fichier.

Un partage courant : laisser le job mettre à jour les conteneurs qui peuvent casser sans conséquence, et seulement télécharger l'image des autres (Home Assistant, une base de données, ton DNS), pour les appliquer toi-même quand tu as le temps.

### Mises à jour système (apt)

Debian et Ubuntu seulement, désactivé par défaut : `'apt' => true` dans `actions`, et `apt install dpkg-repack`. La tuile Mises à jour reçoit alors un bouton « Mettre à jour ». Il ouvre une fenêtre avec ce que `apt upgrade` changerait (après avoir rafraîchi les listes de paquets), correctifs de sécurité signalés, avec un avertissement quand Docker ou le serveur web en fait partie. `apt upgrade` ne supprime ni n'ajoute jamais de paquet ; ce qui en aurait besoin est listé comme laissé en l'état.

La mise à jour tourne en tâche de fond (`systemd-run`, unité `srv-console-apt`), pour survivre au redémarrage du serveur web qu'elle peut mettre à jour ; la fenêtre suit ses étapes et sa sortie, et tu peux la fermer. Dans l'ordre :

1. `apt-get update`, puis le plan de nouveau.
2. **Mise de côté des versions installées** : `dpkg-repack` reconstruit un `.deb` de chaque paquet qui va changer, dans `<data_dir>/apt-snapshots/<id>` (root seulement : ces paquets contiennent tes fichiers de configuration actuels). Rien n'est mis à jour si l'un d'eux n'a pas pu être sauvegardé. Les paquets du noyau sont laissés de côté : ils sont gros et ont déjà leur retour arrière, l'ancien noyau dans le menu de démarrage. Les trois dernières sauvegardes sont gardées.
3. `apt-get upgrade`, en gardant tes fichiers de configuration. `needrestart` redémarre les services qui utilisent une bibliothèque mise à jour.
4. **Contrôles**, plusieurs fois sur trois minutes : services systemd tombés en échec depuis, conteneurs qui tournaient et ne tournent plus, services qui ne répondent plus.

Le résultat dit ce qui est revenu et ce qui ne l'est pas. Dans ce cas, redémarrer l'élément suffit souvent ; sinon « Remettre les versions mises de côté » réinstalle la sauvegarde et bloque ces paquets (`apt-mark hold`), sans quoi les mises à jour de la nuit remettraient aussitôt les nouvelles versions. La fenêtre affiche les paquets bloqués avec un bouton « Débloquer ». Garde en tête qu'un retour arrière réintroduit aussi ce que la mise à jour corrigeait.

Ce qui n'est pas annulé : le noyau, et ce qu'un paquet a migré pendant son installation (rare pour ces mises à jour). La sortie va dans `<data_dir>/apt.log`, les étapes dans `apt.json`, les débuts et résultats dans le journal (`journalctl -t srv-console-apt`). Pour essayer sans rien changer : `sudo /opt/srv-console/bin/srv-console-apt upgrade --dry-run` met les paquets de côté pour de vrai, simule l'installation, fait les contrôles et jette la sauvegarde.

## Sécurité

L'application n'a pas de connexion. Mets-la derrière l'authentification de ton serveur web ou restreins-la à ton réseau local, et fais-le pour la page, les ressources et l'API, pas seulement la page d'accueil. Les deux configurations d'exemple le font.

Vérifie aussi ton virtual host par défaut. Une requête qui ne correspond à aucun de tes virtual hosts (une adresse IP, un nom inconnu) est servie par le premier ou celui par défaut. Si celui-là pointe vers ce dossier sans connexion, toute la console est ouverte à quiconque tape ton IP. Teste : `curl -k https://<ton-ip>/` ne doit pas renvoyer le dashboard.

Si quelqu'un entre quand même, il voit le nom de la machine, les adresses des interfaces, les noms et images des conteneurs, les points de montage, et les noms d'utilisateur et adresses sources des dernières connexions. Considère la page comme privée.

Ce que l'application fait pour se protéger : l'utilisateur web ne lance jamais de commande, sauf via l'unique assistant root décrit plus haut. La page envoie une Content-Security-Policy stricte, ne charge rien depuis l'extérieur et construit son DOM sans `innerHTML`. L'API répond 405 à une mauvaise méthode, et la page comme l'API sont envoyées avec `no-store`.

Et une dernière fois, parce que c'est celle qui coûte cher : garde `/opt/srv-console` à root.

## Dépannage

**« Le collecteur n'a pas encore tourné. »** Regarde `systemctl status srv-console-collect.timer` et `journalctl -u srv-console-collect`. Les causes habituelles : un mauvais chemin dans le fichier de service, ou pas de PHP en ligne de commande.

**Pas de carte des conteneurs.** Elle se masque quand Docker est injoignable. Lance `docker ps` en root : c'est ce que fait le collecteur.

**Pas de température.** La page lit la sonde d'un pilote CPU connu (coretemp, k10temp, zenpower, cpu_thermal) et se rabat sur la première zone thermique. Regarde `cat /sys/class/hwmon/hwmon*/name` et `/sys/class/thermal/thermal_zone0/temp`.

**Un disque manque dans SMART.** Lance `smartctl --scan`, puis `smartctl -a /dev/sdX`. Si smartctl ne le lit pas, le dashboard non plus. Sinon, vérifie `smart.exclude`.

**Un disque USB ne se met jamais en veille.** Quelque chose lui parle en continu. Si son SMART n'est de toute façon pas lisible, mets-le dans `smart.exclude` ; le bouton SMART reste utilisable à la demande.

**Pas de bouton SMART sur un disque.** Les actions doivent être activées, `actions.smart` et `smart.enabled` ne doivent pas valoir false, et le collecteur doit avoir trouvé un disque physique sous ce point de montage (les systèmes de fichiers réseau ou virtuels n'en ont pas).

**Pas de boutons de redémarrage.** `actions.enabled` doit être vrai, le conteneur doit figurer dans `actions.containers` (ou ce doit être `'all'`) et avoir été vu par le collecteur, et la règle sudoers doit exister. Teste le dernier maillon à la main : `sudo -u www-data sudo -n /opt/srv-console/bin/srv-console-action restart <nom>`. Si sudo se plaint que le drapeau « no new privileges » est positionné, ton unité PHP-FPM est isolée avec `NoNewPrivileges` et sudo ne peut pas fonctionner depuis elle.

**La page est dans la mauvaise langue.** Avec `language` sur `auto`, le sélecteur de l'en-tête l'emporte (il est gardé dans un cookie), puis le navigateur. Mets `en` ou `fr` pour en forcer une.

**Une page blanche et un 401.** C'est ton serveur web qui demande une connexion, comme prévu.

## Structure du dépôt

```
public/            ce que sert le serveur web
public/api/        state.php, history.php, action.php, apt.php
public/assets/     app.js, app.css, l'icône, et i18n/ avec les textes anglais et français
src/               les classes PHP
bin/               srv-console-collect, srv-console-action et srv-console-apt, tous lancés en root
config/            config.example.php
deploy/            unités systemd, règle sudoers, exemples Apache et nginx
screenshots/       les images de ce README, toutes issues des données de démo
```

La version anglaise de ce fichier est `README.md`.

## Historique des versions

**1.2.0** (17/12/2026)
- Mises à jour système depuis la tuile Mises à jour (`actions.apt`, désactivé par défaut) : aperçu, `apt upgrade` en tâche de fond, versions installées mises de côté avec `dpkg-repack`, contrôles ensuite, retour arrière et déblocage des paquets.
- Plus de pop-ups du navigateur : confirmations dans une fenêtre de la page, reboot suivi jusqu'au retour du serveur.
- Actualisation rapide du CPU, de la mémoire et du réseau toutes les cinq secondes (`refresh_fast`) ; disques et certificats redessinés seulement quand le collecteur a du nouveau ; aucune requête quand l'onglet est caché.
- Après un redémarrage ou une mise à jour, la ligne affiche « en cours… » jusqu'à ce que le nouvel état arrive.

**1.1.0** (17/12/2026)
- Bouton SMART sur chaque disque : rapport complet et test court dans une fenêtre, la première fenêtre partagée de la page.
- Mises à jour des images Docker : badges « mise à jour », appliqués depuis la page.

**1.0.0** (30/10/2026)
- Première version.

## Crédits

L'apparence s'inspire du snippet [« Dark developer console dashboard »](https://uicookies.com/snippets/dark-developer-console-dashboard/) d'UICookies. Aucun de leurs fichiers n'est inclus : le HTML, le CSS et le JavaScript de ce dépôt sont écrits de zéro. L'idée d'une page PHP unique pour un serveur maison vient d'eZ Server Monitor.

## Licence

MIT, voir `LICENSE`.

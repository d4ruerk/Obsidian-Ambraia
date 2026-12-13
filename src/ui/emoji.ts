// Curated standard Unicode emoji set (no bundled images or fonts) with Italian + English keywords.
const RAW = `
😀 sorriso felice smile happy|😃 gioia joy happy|😄 risata laugh smile|😁 denti grin|😆 ridere lol laugh|😅 sudore imbarazzo sweat|🤣 rotolare risate rofl|😂 lacrime gioia tears laugh|🙂 leggero sorriso slight smile|🙃 sottosopra upside down
🫠 sciogliere caldo imbarazzo melt|😉 occhiolino wink|😊 arrossire blush happy|😇 angelo aureola angel innocent|🥰 amore cuori love adore|😍 innamorato heart eyes love|🤩 stelle occhi star struck|😘 bacio kiss love|😗 bacio semplice kiss|☺️ sorriso caldo warm smile
😚 bacio dolce kiss|😙 bacio felice kiss|🥲 sorriso lacrima bittersweet|😋 goloso yum delicious|😛 linguaccia tongue|😜 occhiolino lingua wink tongue|🤪 matto zany crazy|😝 lingua strizzata squint tongue|🤑 soldi denaro money rich|🤗 abbraccio hug
🤭 mano bocca giggling oops|🫢 occhi aperti sorpresa gasp peek|🫣 sbirciare timido peek|🤫 silenzio zitto shush quiet|🤔 pensare riflessivo think|🫡 saluto militare salute respect|🤐 bocca chiusa segreto zipper|🤨 sopracciglio alzato skeptical|😐 neutro indifferente neutral|😑 inespressivo expressionless
😶 senza parole speechless|🫥 invisibile tratteggiato dotted hidden|😶‍🌫️ testa nuvole fog|😏 sorrisetto smirk|😒 annoiato unamused|🙄 occhi cielo eyeroll|😬 smorfia grimace|😮‍💨 sospiro exhale relief|🤥 naso lungo bugia lie|🫨 tremare scosso shaking shock
😌 sollievo calm relief|😔 pensieroso triste pensive|😪 assonnato sleepy|🤤 sbavare drool|😴 dormire sonno sleep zzz|😷 mascherina malattia mask sick|🤒 termometro febbre sick|🤕 fasciatura ferito hurt|🤢 nausea sick|🤮 vomito vomit
🤧 starnuto sneeze|🥵 caldo afa hot heat|🥶 freddo gelo cold freeze|🥴 stordito woozy dizzy|😵 steso stordito dizzy knock|😵‍💫 spirale ipnosi spiral dizzy|🤯 testa esplosa mind blown shock|🤠 cowboy cappello hat|🥳 festa compleanno party celebrate|🥸 travestimento incognito disguise
😎 occhiali sole cool sunglasses|🤓 occhiali studio nerd geek|🧐 monocolo inspect monocle|😕 confuso confused|🫤 bocca storta meh diagonal|😟 preoccupato worried|🙁 leggero broncio frown|☹️ triste tristezza sad|😮 bocca aperta wow surprised|😯 stupito hushed
😲 sbalordito astonished|😳 imbarazzato arrossito flushed|🥺 supplichevole occhi dolci pleading|🥹 trattenere lacrime holding tears|😦 accigliato frowning|😧 angosciato anguished|😨 spaventato fearful|😰 sudore freddo anxious|😥 triste sollievo disappointed|😢 pianto lacrima cry sad
😭 disperato singhiozzo sob cry|😱 urlo paura scream shock|😖 frustrato confounded|😣 perseverare persevere|😞 deluso disappointed|😓 sudore triste downcast|😩 stanco esausto weary|😫 sfinito tired|🥱 sbadiglio noia yawn tired|😤 sbuffo trionfo triumph steam
😡 rabbia furioso angry mad|😠 arrabbiato angry|🤬 parolacce censura swearing angry|😈 diavolo sorriso devil|👿 diavolo arrabbiato imp|💀 teschio morte skull|☠️ teschio ossa pericolo pirate|💩 cacca poop|🤡 pagliaccio clown|👹 orco demone ogre
👺 folletto goblin|👻 fantasma ghost halloween|👽 alieno ufo extraterrestre|👾 mostro videogioco space invader|🤖 robot ai bot|😺 gatto sorriso cat smile|😸 gatto gioia cat grin|😹 gatto risata cat tears|😻 gatto amore cat heart|😼 gatto furbo cat smirk
😽 gatto bacio cat kiss|🙀 gatto spaventato cat scream|😿 gatto pianto cat cry|😾 gatto arrabbiato cat pout|🙈 non vedo scimmia monkey|🙉 non sento scimmia monkey|🙊 non parlo scimmia monkey|💌 lettera amore love letter|💘 freccia cuore cupid|💝 cuore regalo ribbon
💖 cuore brillante sparkle|💗 cuore crescente growing|💓 cuore battito beating|💞 cuori rotanti revolving|💕 due cuori two hearts|💟 decorazione cuore decoration|❣️ punto esclamativo cuore exclamation|💔 cuore spezzato broken heart|❤️‍🔥 cuore fuoco passione fire heart|❤️‍🩹 cuore bendato guarire mend
❤️ cuore rosso heart love|🩷 cuore rosa pink heart|🧡 cuore arancione orange heart|💛 cuore giallo yellow heart|💚 cuore verde green heart|🩵 cuore azzurro celeste light blue heart|💙 cuore blu blue heart|💜 cuore viola purple heart|🤎 cuore marrone brown heart|🖤 cuore nero black heart
🩶 cuore grigio grey heart|🤍 cuore bianco white heart|💋 bacio labbra kiss lips|🫦 labbra morso bite lip|🫧 bolle acqua sapone bubbles|💯 cento punteggio perfetto 100|💢 rabbia fumetto anger|💥 esplosione boom collision|💫 stella vertigini dizzy sparkle|💦 gocce sudore acqua sweat splash
💨 vento corsa scatto dash|🕳️ buco nero hole|💬 nuvoletta fumetto chat speech|👁️‍🗨️ occhio fumetto witness|🗨️ dialogo sinistro speech|🗯️ fumetto rabbia anger|💭 pensiero nuvoletta thought dream|💤 sonno dormire zzz sleep|👋 ciao mano saluto wave|🤚 dorso mano raised back
🖐️ mano dita cinque splayed|✋ alt stop mano hand|🖖 saluto vulcaniano vulcan|🫱 mano destra rightwards|🫲 mano sinistra leftwards|🫳 palmo giù palm down|🫴 palmo su palm up|🫷 spinta sinistra push left|🫸 spinta destra push right|👌 ok perfetto zero ok
🤌 mano italiana pizzico pinched|🤏 poco piccolo pinch small|✌️ vittoria pace due victory peace|🤞 dita incrociate fortuna crossed fingers|🫰 cuore dita schiocco snap love|🤟 ti amo rock love you|🤘 corna rock metal|🤙 chiamata surf call me|👈 indica sinistra point left|👉 indica destra point right
👆 indica su point up|🖕 dito medio|👇 indica giù point down|☝️ indice su uno point|🫵 indica te point you|👍 pollice su bene like ok|👎 pollice giù male dislike|✊ pugno chiuso fist|👊 pugno saluto punch|🤛 pugno sinistro fist left
🤜 pugno destro fist right|👏 applauso bravo clap|🙌 mani alzate festa hooray|🫶 mani cuore amore heart hands|👐 mani aperte open hands|🤲 palmi uniti offerta palms|🤝 stretta mano accordo handshake|🙏 grazie preghiera per favore pray thanks|✍️ scrivere scrittura penna write|💅 smalto unghie cura nail polish
🤳 selfie telefono camera|💪 muscolo forza palestra strong muscle|🦾 braccio robotico bionic prosthetic|🦵 gamba leg|🦶 piede foot|👂 orecchio ascolto ear|🦻 orecchio apparecchio hearing|👃 naso nose|🧠 cervello mente idea brain mind|🫀 cuore anatomico organ heart
🫁 polmoni respiro lungs|🦷 dente dentista tooth|🦴 osso cane bone|👀 occhi guardare look eyes|👁️ occhio vista eye view|👅 lingua gusto tongue|👄 bocca labbra mouth|👶 neonato bambino baby|🧒 bambino child|👦 ragazzo boy
👧 ragazza girl|🧑 persona person|👱 persona bionda blond|👨 uomo man|🧔 barba beard|👩 donna woman|🧓 anziano older|👴 nonno old man|👵 nonna old woman|🧑‍⚕️ medico dottore salute doctor health
🧑‍🎓 studente laurea graduate study|🧑‍🏫 insegnante professoressa teacher|🧑‍⚖️ giudice legge law judge|🧑‍🌾 contadino agricoltore farmer|🧑‍🍳 cuoco chef cucina cook|🧑‍🔧 meccanico riparazione mechanic|🧑‍🏭 operaio fabbrica worker|🧑‍💼 ufficio impiegato business|🧑‍🔬 scienziato laboratorio scientist|🧑‍💻 programmatore codice computer developer
🧑‍🎤 cantante musica singer|🧑‍🎨 artista pittore arte artist|🧑‍✈️ pilota aereo pilot|🧑‍🚀 astronauta spazio astronaut|🧑‍🚒 pompiere fuoco firefighter|👮 polizia agente police|🕵️ detective investigatore|💂 guardia guard|🥷 ninja segreto stealth|👷 muratore cantiere construction
🤴 principe prince|👸 principessa princess|🧙 mago magia wizard|🧚 fata magia fairy|🧛 vampiro vampire|🧜 sirena mermaid|🧝 elfo elf|🧞 genio lampada genie|🧟 zombie|💃 ballo danza salsa dance
🕺 ballerino discoteca disco|🏃 corsa sport correre run|🚶 camminare passeggiata walk|🧘 yoga meditazione relax meditate|🏋️ pesi palestra sollevamento gym|🚴 bicicletta ciclismo cycling|🏊 nuoto piscina swim|🫂 abbraccio persone hug|👥 gruppo utenti team people|👪 famiglia family
🐶 cane dog puppy|🐱 gatto cat kitty|🐭 topo mouse|🐹 criceto hamster|🐰 coniglio rabbit bunny|🦊 volpe fox|🐻 orso bear|🐼 panda|🐻‍❄️ orso polare polar|🐨 koala
🐯 tigre tiger|🦁 leone lion|🐮 mucca cow|🐷 maiale pig|🐽 muso maiale snout|🐸 rana frog|🐵 scimmia monkey|🐔 gallina pollo chicken|🐧 pinguino penguin|🐦 uccello bird
🐦‍🔥 fenice fuoco phoenix|🐤 pulcino chick|🐣 pulcino uovo hatch|🦆 anatra duck|🦅 aquila eagle|🦉 gufo notte saggezza owl|🦇 pipistrello bat|🐺 lupo wolf|🐗 cinghiale boar|🐴 cavallo horse
🦄 unicorno magia unicorn|🐝 ape miele lavoro bee|🪱 verme worm|🐛 bruco bug caterpillar|🦋 farfalla butterfly|🐌 lumaca lentezza snail|🐞 coccinella fortuna ladybug|🐜 formica ant|🪰 mosca fly|🪲 scarabeo beetle
🪳 scarafaggio cockroach|🦟 zanzara mosquito|🦗 grillo cricket|🕷️ ragno spider|🕸️ ragnatela web|🦂 scorpione scorpion|🐢 tartaruga lentezza turtle|🐍 serpente snake python|🦎 lucertola lizard|🦖 dinosauro t-rex dinosaur
🦕 sauropode dinosaur|🐙 polpo octopus|🦑 calamaro squid|🪼 medusa jellyfish|🦐 gambero shrimp|🦞 aragosta lobster|🦀 granchio crab|🐡 pesce palla blowfish|🐠 pesce tropicale fish|🐟 pesce fish
🐬 delfino dolphin|🐳 balena soffio whale|🐋 balena whale|🦈 squalo shark|🦭 foca seal|🐊 coccodrillo crocodile|🐆 leopardo leopard|🦓 zebra|🦍 gorilla|🦧 orango orangutan
🦣 mammut mammoth|🐘 elefante elephant|🦛 ippopotamo hippo|🦏 rinoceronte rhino|🐪 cammello camel|🐫 dromedario camel|🦒 giraffa giraffe|🦘 canguro kangaroo|🦬 bisonte bison|🐃 bufalo buffalo
🐂 bue ox|🐄 mucca cow|🐎 cavallo corsa racehorse|🐖 maiale pig|🐏 ariete ram|🐑 pecora sheep|🦙 lama alpaca|🐐 capra goat|🦌 cervo deer|🐕 cane passeggio dog
🐩 barboncino poodle|🦮 cane guida guide|🐕‍🦺 cane servizio service|🐈 gatto cat|🐈‍⬛ gatto nero black cat|🪽 ala piuma angelo wing|🪶 piuma scrittura feather|🐓 gallo rooster|🦃 tacchino turkey|🦤 dodo
🦚 pavone peacock|🦜 pappagallo parrot|🦢 cigno swan|🪿 oca goose|🦩 fenicottero flamingo|🕊️ colomba pace dove peace|🐇 coniglio rabbit|🦝 procione raccoon|🦨 puzzola skunk|🦡 tasso badger
🦫 castoro beaver|🦦 lontra otter|🦥 bradipo pigrizia sloth|🐁 topolino mouse|🐀 ratto rat|🐿️ scoiattolo chipmunk|🦔 riccio hedgehog|🐾 impronte zampe paw|🐉 drago dragon|🐲 testa drago dragon
🌵 cactus deserto|🎄 albero natale christmas|🌲 abete pino evergreen|🌳 albero natura tree|🌴 palma spiaggia palm|🪵 legno tronco wood|🌱 germoglio crescita sprout seed|🌿 erba foglie herb|☘️ trifoglio irlanda shamrock|🍀 quadrifoglio fortuna four leaf clover
🎍 bambù decorazione bamboo|🪴 pianta vaso casa plant pot|🎋 albero desideri tanabata|🍃 foglie vento leaf|🍂 foglie autunno fallen|🍁 foglia acero autumn maple|🍄 fungo mushroom|🍄‍🟫 fungo marrone brown mushroom|🐚 conchiglia mare shell|🪸 corallo mare coral
🪨 roccia pietra rock stone|🌾 grano spiga rice sheaf|💐 mazzo fiori bouquet|🌷 tulipano tulip|🪷 loto zen yoga lotus|🌹 rosa amore rose|🥀 rosa appassita wilted|🌺 ibisco fiore hibiscus|🌸 ciliegio primavera cherry blossom|🪻 giacinto lavanda hyacinth
🌼 margherita fiore blossom|🌻 girasole sole sunflower|🌞 sole faccia sun|🌝 luna piena faccia|🌛 luna primo quarto|🌜 luna ultimo quarto|🌚 luna nuova scura|🌕 luna piena full moon|🌖 luna calante|🌗 ultimo quarto
🌘 falce calante|🌑 luna nuova new moon|🌒 falce crescente|🌓 primo quarto|🌔 gibbosa crescente|🌙 mezzaluna notte moon|🌎 terra america globe earth|🌍 terra europa africa world earth|🌏 terra asia earth|🪐 pianeta saturno spazio planet
⭐ stella preferito star|🌟 stella brillante glow|✨ scintille magia idea sparkles|⚡ fulmine energia veloce lightning flash|☄️ cometa meteor comet|🔥 fuoco fiamma caldo fire hot|🌪️ tornado tempesta|🌈 arcobaleno colori rainbow|☀️ sole estate caldo sun sunny|🌤️ sole nuvole partly sunny
⛅ nuvoloso soleggiato|🌥️ molto nuvoloso|☁️ nuvola cloud|🌦️ sole pioggia|🌧️ pioggia雨 rain|⛈️ temporale fulmine storm|🌩️ lampo|🌨️ neve fiocchi snow|❄️ fiocco neve freddo inverno snowflake|☃️ pupazzo neve snowman
⛄ pupazzo neve|🌬️ vento soffio wind|💧 goccia acqua water drop|🌊 onda mare oceano wave sea|☂️ ombrello aperto umbrella|☔ ombrello pioggia rain|🍏 mela verde green apple|🍎 mela rossa apple|🍐 pera pear|🍊 mandarino arancia orange
🍋 limone giallo lemon|🍋‍🟩 lime verde lime|🍌 banana|🍉 anguria cocomero watermelon|🍇 uva vino grapes|🍓 fragola strawberry|🫐 mirtilli blueberries|🍈 melone melon|🍒 ciliegie cherries|🍑 pesca peach
🥭 mango|🍍 ananas pineapple|🥥 cocco coconut|🥝 kiwi|🍅 pomodoro tomato|🫒 oliva olive|🥑 avocado|🍆 melanzana eggplant|🥔 patata potato|🥕 carota carrot
🌽 mais pannocchia corn|🌶️ peperoncino piccante chili pepper|🫑 peperone bell pepper|🥒 cetriolo cucumber|🥬 verdura insalata leafy|🥦 broccoli|🧄 aglio garlic|🧅 cipolla onion|🫛 baccello piselli pea pod|🫚 zenzero ginger
🥜 arachidi noccioline peanuts|🫘 fagioli beans|🌰 castagna chestnut|🍞 pane bread|🥐 cornetto brioche croissant|🥖 baguette|🫓 pane pita flatbread|🥨 pretzel|🥯 bagel|🥞 pancake frittelle
🧇 waffle|🧀 formaggio cheese|🍖 carne osso meat|🍗 coscia pollo chicken|🥩 bistecca steak|🥓 pancetta bacon|🍔 hamburger burger|🍟 patatine fritte fries|🍕 pizza italia|🌭 hot dog
🥪 panino sandwich|🌮 taco|🌯 burrito|🫔 tamale|🥙 kebab pita|🧆 falafel|🥚 uovo egg|🍳 padella uovo cucinare cooking egg|🥘 paella padella|🍲 pentola zuppa stew pot
🫕 fonduta fondue|🥣 ciotola cereali bowl|🥗 insalata salad|🍿 popcorn cinema|🧈 burro butter|🧂 sale salt|🥫 cibo scatola canned|🍱 bento pranzo|🍘 cracker riso|🍙 onigiri riso
🍚 riso rice|🍛 curry riso|🍜 ramen pasta spaghetti noodle|🍝 spaghetti pasta|🍠 patata dolce|🍢 spiedino oden|🍣 sushi|🍤 gambero fritto tempura|🍥 kamaboko|🥮 torta luna mooncake
🍡 dango|🥟 ravioli gyoza dumpling|🥠 biscotto fortuna fortune cookie|🥡 cibo asporto takeout|🦪 ostrica oyster|🍦 gelato cono ice cream|🍧 granita|🍨 coppa gelato|🍩 ciambella donut|🍪 biscotto cookie
🎂 torta compleanno cake birthday|🍰 fetta torta slice cake|🧁 cupcake muffin|🥧 crostata torta pie|🍫 cioccolato barretta chocolate|🍬 caramella candy|🍭 lecca lecca lollipop|🍮 budino creme caramel|🍯 miele vasetto honey|🍼 biberon latte
🥛 bicchiere latte milk|☕ caffè tazza pausa espresso coffee|🫖 teiera tè teapot|🍵 tè verde matcha tea|🍶 sake|🍾 bottiglia champagne festa|🍷 vino calice wine|🍸 cocktail martini|🍹 drink tropicale|🍺 birra boccale beer
🍻 birre brindisi cheers|🥂 calici brindisi toast|🥃 whisky bicchiere|🫗 versare liquido pour|🥤 bibita cannuccia soda|🧋 bubble tea boba|🧃 succo frutta juice|🧉 mate|🧊 ghiaccio cubetto ice|🥢 bacchette chopsticks
🍽️ piatto posate ristorante dinner|🍴 forchetta coltello posate|🥄 cucchiaio spoon|🔪 coltello cucina knife|🫙 barattolo vaso jar|🏔️ montagna neve mountain|⛰️ montagna mountain|🌋 vulcano volcano|🗻 monte fuji|🏕️ campeggio tenda camp
🏖️ spiaggia ombrellone mare beach|🏜️ deserto desert|🏝️ isola deserta island|🏞️ parco nazionale park|🏟️ stadio stadium|🏛️ museo monumento tempio museum|🏗️ cantiere gru construction|🧱 mattoni muro brick|🛖 capanna hut|🏘️ case quartiere houses
🏚️ casa abbandonata|🏠 casa abitazione home house|🏡 casa giardino|🏢 edificio ufficio lavoro office|🏣 posta giappone|🏤 ufficio postale|🏥 ospedale salute hospital|🏦 banca soldi bank|🏨 albergo hotel|🏩 hotel amore
🏪 minimarket negozio store|🏫 scuola studio school|🏬 grande magazzino mall|🏭 fabbrica industria factory|🏯 castello giapponese|🏰 castello fortezza castle|💒 matrimonio chiesa wedding|🗼 torre tokyo tower|🗽 statua libertà|⛪ chiesa church
🕌 moschea mosque|🛕 tempio induista|🕍 sinagoga|⛩️ santuario torii|🕋 kaaba|⛲ fontana fountain|⛺ tenda campeggio tent|🌁 nebbia ponte foggy|🌃 notte città stelle night|🏙️ grattacieli città skyline city
🌄 alba montagna sunrise|🌅 alba mare tramonto|🌆 tramonto città|🌇 tramonto sunset|🌉 ponte notte bridge|♨️ terme spa|🎠 giostra cavalli|🛝 scivolo parco|🎡 ruota panoramica|🎢 montagne russe
💈 barbiere|🎪 circo tendone|🚂 locomotiva treno train|🚃 vagone treno|🚄 treno alta velocità|🚅 treno proiettile|🚆 treno|🚇 metropolitana metro|🚈 tram leggero|🚉 stazione
🚊 tram|🚝 monorotaia|🚞 ferrovia montagna|🚋 vagone tram|🚌 autobus bus|🚍 autobus frontale|🚎 filobus|🚐 pulmino minivan|🚑 ambulanza emergenza ambulance|🚒 camion pompieri fire
🚓 auto polizia police car|🚔 polizia|🚕 taxi|🚖 taxi|🚗 automobile macchina car|🚘 auto frontale|🚙 suv fuoristrada|🛻 pickup furgone|🚚 camion trasporto delivery truck|🚛 autoarticolato tir
🚜 trattore fattoria|🏎️ auto corsa formula|🏍️ moto motocicletta motorcycle|🛵 scooter motorino|🦽 sedia rotelle|🦼 sedia rotelle elettrica|🛺 tuk tuk|🚲 bicicletta bici bike bicycle|🛴 monopattino scooter|🛹 skateboard
🛼 pattini|🚏 fermata bus|🛣️ autostrada highway|🛤️ binari ferroviari|🛢️ barile petrolio|⛽ benzina carburante distributore fuel|🛞 ruota pneumatico wheel|🚨 sirena allarme emergenza siren|🚥 semaforo orizzontale|🚦 semaforo verticale traffic
🛑 stop segnale divieto|🚧 lavori in corso|⚓ ancora nave porto anchor|🛟 salvagente aiuto lifebuoy|⛵ barca vela sailboat|🛶 canoa kayak|🚤 motoscafo|🛳️ nave crociera ship|⛴️ traghetto ferry|🛥️ yacht
🚢 nave grande ship|✈️ aereo viaggio volo airplane flight travel|🛩️ piccolo aereo|🛫 decollo partenza departure|🛬 atterraggio arrivo arrival|🪂 paracadute parachute|💺 sedile aereo seat|🚁 elicottero helicopter|🚟 funivia|🚠 cabinovia
🚡 funivia montagna|🛰️ satellite spazio antenna|🚀 razzo lancio startup progetto rocket launch|🛸 disco volante ufo|🛎️ campanello hotel bell|🧳 valigia bagaglio viaggio luggage travel|⌛ clessidra tempo hourglass|⏳ clessidra scorrere time|⌚ orologio polso watch|⏰ sveglia allarme alarm clock
⏱️ cronometro stopwatch|⏲️ timer contaminuti|🕰️ orologio tavolo mantel|🕛 ore dodici|🕧 dodici e mezza|🌡️ termometro temperatura meteo|🎃 zucca halloween pumpkin|🎆 fuochi artificio capodanno fireworks|🎇 stellina scintillante|🧨 petardo dinamite
🎈 palloncino festa balloon|🎉 coriandoli festa party celebrate|🎊 palla coriandoli confetti|🎎 bambole|🎏 carpe|🎐 campanella vento|🎑 luna|🧧 busta rossa|🎀 fiocco nastro ribbon|🎁 regalo pacco gift present
🎗️ nastro memoria|🎟️ biglietti spettacolo ticket|🎫 biglietto ingresso ticket|🎖️ medaglia onore medal|🏆 trofeo coppa vittoria premio trophy win|🏅 medaglia sport|🥇 primo posto oro medaglia gold first|🥈 secondo posto argento silver|🥉 terzo posto bronzo bronze|⚽ calcio pallone football soccer
⚾ baseball|🥎 softball|🏀 basket pallacanestro basketball|🏐 pallavolo volleyball|🏈 football americano|🏉 rugby|🎾 tennis|🥏 frisbee|🎳 bowling|🏏 cricket
🏑 hockey prato|🏒 hockey ghiaccio|🥍 lacrosse|🏓 ping pong tennis tavolo|🏸 badminton|🥊 guantone boxe boxing|🥋 arti marziali judo karate|🥅 porta rete goal|⛳ golf buca bandiera|⛸️ pattinaggio ghiaccio
🎣 pesca canna fishing|🤿 maschera subacquea diving|🎽 canotta corsa|🎿 sci neve ski|🛷 slitta|🥌 curling|🎯 bersaglio obiettivo target goal focus|🪀 yoyo|🪁 aquilone kite|🎱 biliardo palla 8
🔮 sfera cristallo futuro previsione crystal ball|🪄 bacchetta magica magia magic|🎮 videogioco controller gaming|🕹️ joystick arcade|🎰 slot machine casino|🎲 dado gioco fortuna dice random|🧩 puzzle pezzo soluzione|🧸 orsacchiotto peluche teddy|🪅 pignatta|🪩 palla specchi disco
🪆 matrioska|♠️ picche carte|♥️ cuori carte|♦️ quadri carte|♣️ fiori carte|♟️ scacchi pedone strategia chess|🃏 jolly carte joker|🀄 mahjong|🎴 carte fiori|🎭 teatro maschere arte drama theater
🖼️ quadro cornice galleria arte painting frame|🎨 tavolozza colori pittura arte palette art design|🧵 filo cucito thread|🪡 ago cucito needle|🧶 gomitolo lana yarn|🪢 nodo corda knot|🪭 ventaglio fan|🪮 pettine comb|👓 occhiali lettura glasses|🕶️ occhiali sole
🥽 occhiali protezione|🥼 camice laboratorio|🦺 gilet sicurezza|👔 cravatta lavoro ufficio tie|👕 maglietta tshirt|👖 jeans pantaloni|🧣 sciarpa|🧤 guanti|🧥 cappotto|🧦 calzini
👗 vestito abito dress|👘 kimono|👙 costume|🩲 slip|🩳 pantaloncini|👜 borsa borsetta bag|👛 portamonete|🛍️ shopping acquisti|🎒 zaino scuola viaggio backpack|🩴 infradito
👞 scarpa elegante|👟 scarpa ginnastica sneaker|🥾 scarpone montagna|👠 tacco scarpa|👑 corona re regina crown king|👒 cappello paglia|🎩 cilindro cappello|🎓 tocco laurea università graduation study|🧢 cappellino|🪖 elmetto
📿 rosario|💄 rossetto|💍 anello matrimonio diamante ring|💎 diamante gemma valore diamond gem|🔇 muto silenzio mute|🔈 volume basso speaker|🔉 volume medio|🔊 volume alto altoparlante audio|📢 megafono annuncio megaphone|📣 megafono tifo
📯 corno postale|🔔 campanella notifica avviso bell|🔕 notifiche silenziate|🎼 spartito musica score|🎵 nota musicale musica music note|🎶 note musicali|🎙️ microfono studio podcast mic|🎚️ slider livello mixer|🎛️ manopole controllo audio|🎤 microfono karaoke canto mic
🎧 cuffie ascolto musica headphones|📻 radio|🎷 sassofono jazz|🪗 fisarmonica|🎸 chitarra musica guitar|🎹 pianoforte tastiera piano|🎺 tromba|🎻 violino|🪕 banjo|🥁 tamburo batteria drum
🪘 bongo conga|🪇 maracas|🪈 flauto flute|📱 smartphone telefono cellulare phone mobile|📲 chiamata telefono|☎️ telefono fisso|📞 cornetta telefono|📟 cercapersone|📠 fax|🔋 batteria carica battery
🪫 batteria scarica low battery|🔌 spina elettrica corrente plug power|💻 computer portatile laptop pc|🖥️ monitor desktop schermo|🖨️ stampante stampa printer|⌨️ tastiera scrivere keyboard|🖱️ mouse clic|🖲️ trackball|💽 minidisc|💾 floppy salva salvataggio save
💿 cd disco|📀 dvd disco|🧮 abaco calcolo math|🎥 cinepresa video|🎞️ pellicola film|📽️ proiettore cinema|🎬 ciak azione film cinema movie|📺 televisione tv schermo|📷 fotocamera foto camera photo|📸 fotocamera flash
📹 videocamera video|📼 videocassetta|🔍 lente ingrandimento cerca search|🔎 lente destra search|🕯️ candela luce candle|💡 lampadina idea pensiero brillant idea light|🔦 torcia luce flashlight|🏮 lanterna rossa|🪔 lampada olio|📔 quaderno diario copertina notebook
📕 libro chiuso rosso book|📖 libro aperto lettura read book|📗 libro verde|📘 libro blu|📙 libro arancione|📚 libri libreria studio books library|📓 quaderno appunti notebook|📒 registro contabilità ledger|📃 pagina piegata document|📜 pergamena rotolo scroll
📄 pagina documento file page document|📰 giornale notizie news|🗞️ giornale arrotolato|📑 segnalibri linguette tabs bookmarks|🔖 segnalibro preferito bookmark|🏷️ etichetta tag label|💰 sacco soldi denaro money bag|🪙 moneta coin|💴 yen|💵 dollaro soldi
💶 euro soldi denaro money|💷 sterlina|💸 soldi volano spesa spend|💳 carta credito pagamento card|🧾 scontrino ricevuta fattura receipt|💹 grafico borsa yen|✉️ busta lettera posta mail email|📧 email messaggio|📨 posta arrivo inbox|📩 posta uscita outbox
📤 vassoio uscita upload|📥 vassoio ingresso download inbox|📦 pacco scatola archivio box package|📫 cassetta posta piena|📪 cassetta vuota|📬 posta arrivo|📭 nessuna posta|📮 buca lettere|🗳️ urna voto elezioni vote|✏️ matita modifica scrivi pencil edit
✒️ stilografica penna pen|🖋️ penna stilografica fountain pen|🖊️ penna biro pen|🖌️ pennello arte brush|🖍️ pastello crayon|📝 nota appunto blocco scrivere memo note edit|💼 valigetta lavoro business briefcase|📁 cartella folder|📂 cartella aperta open folder|🗂️ divisori schede schedario index
📅 calendario data agenda calendar date|📆 calendario strappo|🗒️ blocco spirale appunti notepad|🗓️ calendario spirale|📇 rubrica contatti rolodex|📈 grafico crescita trend up chart|📉 grafico calo down chart|📊 grafico barre statistiche chart stats|📋 appunti clipboard checklist|📌 puntina fissa fissato pin
📍 posizione mappa luogo pin location|📎 graffetta allegato paperclip attach|🖇️ graffette collegate|📏 righello misura ruler|📐 squadra geometria triangle|✂️ forbici taglia scissors cut|🗃️ archivio scatola file box|🗄️ schedario mobiletti cabinet|🗑️ cestino elimina cancella trash delete|🔒 lucchetto chiuso sicurezza privato lock security
🔓 lucchetto aperto sbloccato unlock|🔏 lucchetto penna privacy|🔐 lucchetto chiave protetto encrypted|🔑 chiave accesso password key|🗝️ chiave antica segreto old key|🔨 martello strumento hammer tool|🪓 ascia accetta axe|⛏️ piccone lavoro pick|⚒️ martello piccone|🛠️ martello chiave inglese strumenti tools settings
🗡️ pugnale spada|⚔️ spade incrociate battaglia fight|🛡️ scudo protezione sicurezza difesa shield security protect|🪚 sega falegnameria saw|🔧 chiave inglese impostazioni wrench fix|🪛 cacciavite screwdriver|🔩 dado bullone bolt|⚙️ ingranaggio impostazioni sistema gear settings config|🗜️ morsetto compress|⚖️ bilancia legge giustizia equilibrio scale law
🦯 bastone bianco|🔗 collegamento link catena url chain link|⛓️ catene|⛓️‍💥 catena spezzata libera broken chain|🪝 gancio hook|🧰 cassetta attrezzi toolbox|🧲 calamita magnete magnet|🪜 scala gradini ladder|⚗️ alambicco chimica|🧪 provetta laboratorio scienza test experiment
🧫 piastra petri biologia|🧬 dna genetica scienza biology|🔬 microscopio ricerca science|🔭 telescopio astronomia stelle telescope|📡 parabola antenna satellite|💉 siringa vaccino medicina|🩸 goccia sangue|💊 pillola medicina salute pill|🩹 cerotto cura bandaid|🩺 stetoscopio medico doctor
🩻 radiografia raggi x xray|🚪 porta accesso ingresso door|🛗 ascensore elevator|🪞 specchio mirror|🪟 finestra window|🛏️ letto sonno camera bed sleep|🛋️ divano relax casa sofa|🪑 sedia chair|🚽 bagno wc|🪠 sturalavandino
🚿 doccia shower|🛁 vasca bagno bath|🪤 trappola|🪒 rasoio|🧴 flacone crema|🧷 spilla balia|🧹 scopa pulizia broom clean|🧺 cesto bucato basket|🧻 carta igienica|🪣 secchio bucket
🧼 sapone pulizia soap|🪥 spazzolino denti|🧽 spugna clean|🧯 estintore sicurezza fire|🛒 carrello spesa shopping cart|🏧 bancomat atm|🚮 cestino rifiuti|🚰 acqua potabile|♿ accessibilità wheelchair|🚹 uomo wc
🚺 donna wc|🚻 bagni|🚼 fasciatoio|🛂 controllo passaporti|🛃 dogana|🛄 ritiro bagagli|🛅 deposito bagagli|⚠️ attenzione avviso pericolo warning alert|🚸 bambini attraversamento|⛔ accesso vietato divieto stop
🚫 proibito vietato blocco no ban|🚳 bici vietate|🚭 vietato fumare|🚯 non gettare rifiuti|🚱 acqua non potabile|🚷 pedoni vietati|📵 cellulari vietati|🔞 vietato minori 18|☢️ radioattivo pericolo|☣️ rischio biologico biohazard
⬆️ freccia su alto up|↗️ freccia alto destra up right|➡️ freccia destra avanti next right|↘️ freccia basso destra down right|⬇️ freccia giù basso down|↙️ freccia basso sinistra|⬅️ freccia sinistra indietro back left|↖️ freccia alto sinistra|↕️ freccia su giù vertical|↔️ freccia sinistra destra horizontal
↩️ torna indietro reply undo|↪️ inoltra forward|⤴️ curva su|⤵️ curva giù|🔃 ricarica aggiorna rotazione reload refresh|🔄 sincronizza aggiorna ciclo sync refresh cycle|🔙 indietro back|🔚 fine end|🔛 attivo on|🔜 presto in arrivo soon
🔝 cima inizio top|🛐 luogo culto|⚛️ atomo scienza fisica atom|🕉️ om|✡️ stella david|☸️ ruota dharma|☯️ yin yang equilibrio balance|✝️ croce|☦️ croce ortodossa|☪️ mezzaluna stella
☮️ pace simbolo peace|🕎 menorah|🔯 stella sei punte|🪯 khanda|♈ ariete|♉ toro|♊ gemelli|♋ cancro|♌ leone|♍ vergine
♎ bilancia|♏ scorpione|♐ sagittario|♑ capricorno|♒ acquario|♓ pesci|⛎ ofiuco|🔀 mescola casuale shuffle|🔁 ripeti ciclo loop repeat|🔂 ripeti uno
▶️ play avvia riproduci start|⏩ avanti veloce|⏭️ prossimo brano next|⏯️ play pausa|◀️ indietro prev|⏪ riavvolgi|⏮️ brano precedente|🔼 triangolo su|⏫ su veloce|🔽 triangolo giù
⏬ giù veloce|⏸️ pausa pause|⏹️ stop ferma|⏺️ registra record|⏏️ espelli eject|🎦 cinema|🔅 luminosità bassa|🔆 luminosità alta|📶 segnale campo wifi rete signal|🛜 wireless wifi rete connessione wifi internet
📳 vibrazione|📴 telefono spento|♀️ simbolo donna female|♂️ simbolo uomo male|⚧️ simbolo transgender|✖️ moltiplica croce errore multiply|➕ più aggiungi nuovo plus add|➖ meno togli rimuovi minus|➗ diviso divide|🟰 uguale equals
♾️ infinito sempre infinity forever|‼️ doppio esclamativo|⁉️ esclamativo interrogativo|❓ domanda aiuto punto interrogativo help question|❔ domanda grigia|❕ esclamativo grigio|❗ importante attenzione esclamativo alert important|〰️ onda linea|💱 cambio valuta|💲 simbolo dollaro
⚕️ medicina caduceo|♻️ riciclo ambiente recycle|⚜️ giglio fleur|🔱 tridente|📛 badge nome|🔰 principiante nuovo beginner|⭕ cerchio rosso ok|✅ spunta verde fatto completato ok check done|☑️ spunta checkbox fatto done|✔️ segno spunta check
❌ croce errore chiudi no cancel wrong|❎ croce quadrata|➰ riccio loop|➿ doppio riccio|〽️ segno parte|✳️ asterisco otto|✴️ stella otto|❇️ scintilla|©️ copyright|®️ registrato
™️ marchio|#️⃣ cancelletto tag hashtag|*️⃣ asterisco|0️⃣ zero|1️⃣ uno|2️⃣ due|3️⃣ tre|4️⃣ quattro|5️⃣ cinque|6️⃣ sei
7️⃣ sette|8️⃣ otto|9️⃣ nove|🔟 dieci|🔠 maiuscole abc|🔡 minuscole|🔢 numeri 123|🔣 simboli|🔤 alfabeto abc|🅰️ gruppo a
🆎 gruppo ab|🅱️ gruppo b|🆑 cancella cl|🆒 cool figo|🆓 gratis gratuito free|ℹ️ info informazioni help|🆔 identità documento id|Ⓜ️ metro m|🆕 nuovo novità new|🆖 ng
🅾️ gruppo o|🆗 ok bene va bene|🅿️ parcheggio p|🆘 sos aiuto emergenza help|🆙 su aggiorna up|🆚 contro vs|🔴 cerchio rosso pallino red circle|🟠 cerchio arancione orange circle|🟡 cerchio giallo yellow circle|🟢 cerchio verde green circle
🔵 cerchio blu blue circle|🟣 cerchio viola purple circle|🟤 cerchio marrone brown circle|⚫ cerchio nero black circle|⚪ cerchio bianco white circle|🟥 quadrato rosso red square|🟧 quadrato arancione orange square|🟨 quadrato giallo yellow square|🟩 quadrato verde green square|🟦 quadrato blu blue square
🟪 quadrato viola purple square|🟫 quadrato marrone brown square|⬛ quadrato nero black square|⬜ quadrato bianco white square|🔶 diamante arancione|🔷 diamante blu|🔸 piccolo diamante arancione|🔹 piccolo diamante blu|🔺 triangolo rosso su|🔻 triangolo rosso giù
💠 diamante fiore|🔘 pulsante radio|🔲 quadrato bordo nero|🔳 quadrato bordo bianco|🏁 bandiera scacchi arrivo finish goal|🚩 bandiera rossa avviso flag warning|🎌 bandiere incrociate|🏴 bandiera nera|🏳️ bandiera bianca resa|🏳️‍🌈 bandiera arcobaleno rainbow pride
🏳️‍⚧️ bandiera trans|🏴‍☠️ bandiera pirata pirate|🇮🇹 italia bandiera italy flag|🇪🇺 unione europea europa eu flag|🇺🇸 stati uniti america usa flag|🇬🇧 regno unito inghilterra uk flag|🇫🇷 francia france flag|🇩🇪 germania germany flag|🇪🇸 spagna spain flag|🇵🇹 portogallo portugal flag
🇨🇭 svizzera switzerland flag|🇦🇹 austria flag|🇳🇱 paesi bassi olanda netherlands flag|🇧🇪 belgio belgium flag|🇸🇪 svezia sweden flag|🇳🇴 norvegia norway flag|🇩🇰 danimarca denmark flag|🇫🇮 finlandia finland flag|🇵🇱 polonia poland flag|🇬🇷 grecia greece flag
🇮🇪 irlanda ireland flag|🇨🇦 canada flag|🇧🇷 brasile brazil flag|🇦🇷 argentina flag|🇲🇽 messico mexico flag|🇯🇵 giappone japan flag|🇰🇷 corea sud korea flag|🇨🇳 cina china flag|🇮🇳 india flag|🇦🇺 australia flag
🇳🇿 nuova zelanda new zealand flag|🇺🇦 ucraina ukraine flag|🇸🇦 arabia saudita saudi arabia flag|🇦🇪 emirati arabi uae flag|🇹🇷 turchia turkey flag
`;

export interface EmojiItem {
	char: string;
	keywords: string;
}

export const EMOJIS: EmojiItem[] = RAW.split(/[|\n]/)
	.map((s) => s.trim())
	.filter(Boolean)
	.map((s) => {
		const i = s.indexOf(' ');
		return i < 0 ? { char: s, keywords: '' } : { char: s.slice(0, i), keywords: s.slice(i + 1).toLowerCase() };
	});

export function searchEmoji(q: string): EmojiItem[] {
	const t = q.trim().toLowerCase();
	if (!t) return EMOJIS;
	return EMOJIS.filter((e) => e.keywords.includes(t) || e.char === t);
}

export function randomEmoji(): string {
	const pool = EMOJIS.slice(0, 1264);
	return pool[Math.floor(Math.random() * pool.length)].char;
}

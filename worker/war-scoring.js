import { normalize } from './domain.js';

// WAR's points grid, observed 2026-11-27. Shared values are stored once per source.
const common = "Barbarian Chest|Bone Chest|Cobra Chest|Elegant Chest|Fire Chest|Forgotten Chest|Gnome Workshop Chest|Infernal Chest|Mayan Chest|Orc Chest|Sand Chest|Stone Chest";
const epic = "Abandoned Chest|Ancient Bastion Chest|Ancient Warrior's Chest|Barbarian Chest|Braided Chest|Chest of the Cursed|Cobalt Chest|Harpy Chest|House of Horrors Chest|Minotaur Chest|Priest's Chest|Scarab Chest|Scorpion Chest|Titansteel Chest|Trillium Chest|Turtle Chest|White Wood Chest";
const rules = [];
function add(category, source, points, names, aliases = []) {
  const level = Number(source.match(/\blevel (\d+)/i)?.[1] || 0);
  for (const matchName of names.split('|')) {
    rules.push({ id: 'war-' + normalize(source + ' ' + matchName).replaceAll(' ', '-'), category, source, level, points, matchName, aliases });
  }
}

for (const [level, points] of [[5,0],[10,5],[15,25],[20,80],[25,275]]) {
  add('Common Crypt', 'Level '+level+' Common Crypt', points, common, ['Level '+level+' Crypt']);
}
for (const [level, points] of [[10,8],[15,40],[20,140],[25,360],[30,600]]) {
  add('Rare Crypt', 'Level '+level+' Rare Crypt', points, 'Rare Dragon Chest');
}
for (const [level, points] of [[15,60],[20,225],[25,450],[30,700],[35,1000]]) {
  add('Epic Crypt', 'Level '+level+' Epic Crypt', points, epic);
  add('Tartaros Crypt', 'Tartaros Crypt Level '+level, points, 'Tartaros Chest', ['Level '+level+' Tartaros Crypt']);
}
add('Tartaros Crypt','Tartaros Crypt Level 10',8,'Tartaros Chest',['Level 10 Tartaros Crypt']);
for (const [level, points] of [[10,4],[15,20],[20,60],[25,140],[30,300]]) {
  add('Elven Citadel', 'Level '+level+' Citadel', points, 'Elven Citadel Chest', ['Level '+level+' Elven Citadel']);
}
for (const [level, points] of [[20,60],[25,140]]) {
  add('Cursed Citadel', 'Level '+level+' Cursed Citadel', points, 'Cursed Citadel Chest');
}
for (const level of ['10-14','15-19','20-24','25-29','30-34','35-39','40-44','45']) {
  add('Ancients', 'Level '+level+' Vault of the Ancients', 0, 'Sapphire Chest');
}
for (const level of ['20-24','25-29','30-34','35-39','40-44','45']) {
  add('Runic', 'Level '+level+' Raid Runic Squad', 0, 'Runic Chest');
}
add('Ancients','Epic Ancient Squad',0,"Godlike Golden Guardian Chest|Golden Guardian Ascendant Chest|Golden Guardian Epic Chest|Golden Guardian Legendary Chest");
add('Ancients','Rise of the Ancients Event',0,"Ancients' Chest|Quick March Chest");
add('Seasonal Store','Seasonal Store',0,'Forest Chest');
add('Ragnarök Shop','Jörmungandr Shop',0,"Jörmungandr's Chest",['Jormungandr Shop','Ragnarök Shop','Ragnarok Shop']);

const heroic = ['Undead Chest','Elven Chest','Cursed Chest','Barbarian Chest','Inferno Chest'];
for (let level = 16; level <= 45; level++) {
  const points = level < 20 ? 25 : level < 25 ? 60 : level <= 30 ? 150 : level <= 35 ? 350 : level <= 40 ? 625 : 1000;
  add('Heroic Monster', 'Level '+level+' Heroic Monster', points, heroic[(level-16)%5]);
}
for (const [source, name, points=500] of [
  ["Arachne's Swarm Epic Squad",'Arachne Chest'],['Beastman Epic Squad','Easter Chest'],['Bloomfang Epic Squad','Bloomfang Chest'],
  ['Doomtree Epic Squad','Doomtree Chest'],['Epic Arcanomancer Squad','Arcane Chest'],['Epic Ashen Squad','Ascendant Ashen Chest',250],
  ['Epic Ashen Squad','Legendary Ashen Chest'],['Epic Basilisk Squad','Basilisk Chest'],['Epic Briareus Squad','Briareus Chest'],
  ['Epic Chimera Squad','Chimera Chest'],['Epic Fenrir Squad',"Fenrir's Chest"],['Epic Inferno Squad',"Fire Hydra Chest|Hells Blacksmith's Chest"],
  ['Epic Jörmungandr Squad',"Jörmungandr's Chest"],['Epic Undead Squad','Epic Monster Chest'],['Fallen King Squad','Fallen King Chest'],
  ['Forest Hermit Epic Squad','Forest Hermits Chest'],['Epic Frozen Squad','Frozen Chest'],['Jack Reaper Epic Squad','Jack Reaper Chest'],
  ['Shadow City','Shadow Chest'],['Vineweaver Epic Squad','Vineweaver Chest'],['Epic Yao Squad','Yao Chest'],['Yokai Epic Squad','Lotus Chest'],
]) add('Epic Squad',source,points,name);
for (const [name,points] of [['Bronze',35],['Golden',375],['Magic',1000],['Precious',625],['Silver',125],['Wooden',5]]) {
  add('Store','Bank',points,name+' Chest');
  add('Tournaments','Clash for the Throne',points,name+' Chest');
}
add('Store','Bank',10,"Conqueror's Chest");
for (const [category,source,points,names] of [
  ['Dark Omens','Dark Omens Event',50,'Dark Omens Chest'],['Dark Omens','Dark Omens Event',10,'Omen Chest'],
  ['Dark Omens','Spoils of Dread Event',0,'Spoils of Dread Chest'],['Dark Omens','Summoning Dark Omens',0,'Epic Omen Chest|Major Omen Chest|Minor Omen Chest'],
  ['Events','Autumnfest',10,'Autumn Gift'],['Events','Autumnfest',0,'Autumn Master Chest'],['Events','Carrot Monster',10,'Carrot Chest'],
  ['Events','Christmas Ritual Tournament',10,'Snowman Chest'],['Events','Nisse Invasion',25,'Nisse Chest'],['Events','Pumpkin Harvest',10,'Pumpkin Chest'],
  ['Events','Rotwood Queen',0,'Rotwood Queen Chest'],['Events','Sakura of Plenty',25,'Sakura of Plenty Chest'],['Events','Yogwai',10,'Yogwai Chest'],
  ["Hermes' Store","Hermes' Store",50,'Hermes Chest'],['Other','Arena',1,"Gladiator's Chest"],
  ['Other','Clan Wealth',0,'Ascendant Chest of Wealth|Common Chest of Wealth|Epic Chest of Wealth|Legendary Chest of Wealth|Rare Chest of Wealth|Uncommon Chest of Wealth'],
  ['Other','Story',0,"Governor's Chest"],['Tournaments','Alchemy',25,'Prepared Alchemical Cauldron'],['Tournaments','Authority Rush',10,'Chest of Authority'],
  ['Tournaments',"Azada's Shop",50,"Azada's Chest"],['Tournaments','Dark Omens',0,'Dark Omens Ranking Chest'],
  ['Tournaments','Trials of Olympus',0,'Olympus Chest|Olympus Elite Chest'],['Tournaments','Mercenary Exchange',250,"Merchant's Chest"],
  ['Tournaments','Ragnarök',0,"Fenrir's Chest"],['Tournaments','Sacred Rituals Tournament',10,'Sacred Rituals Chest'],
  ['Tournaments','The Great Hunt',0,'Great Hunt Chest'],['Tournaments','Union of Triumph',0,'Union Chest'],
  ['Union of Triumph','Mimic Chest',25,'Pacified Mimic Chest'],['Union of Triumph','Union of Triumph Personal Reward',50,'Union Chest'],
]) add(category,source,points,names);

export const warRules = rules;

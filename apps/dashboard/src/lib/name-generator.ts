const choices = [
	['kitten', 'cat', 'neko', 'kbity', 'puppy', 'dog', 'doggy', 'ouppy', 'rabbit', 'bunny', 'bnuuy'],
	['box', 'stack', 'rack', 'server', 'node', 'loaf']
];

const choose = (i: number) => choices[i][Math.floor(Math.random() * choices[i].length)];

export const generateServerName = () => choose(0) + choose(1);

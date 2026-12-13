export function debounce<T extends unknown[]>(func: (...args: T) => void, delay: number) {
	let timeout: NodeJS.Timeout | undefined;
	const cancel = () => clearTimeout(timeout);
	const schedule = (...args: T) => {
		cancel();
		timeout = setTimeout(() => func(...args), delay);
	};
	return Object.assign(schedule, { cancel });
}


function generateRandomString(length) {
    const chars = 'abcdefghijklmnopqrstuvwxyz0123456789';
    let result = '';
    for (let i = 0; i < length; i++) {
        result += chars.charAt(Math.floor(Math.random() * chars.length));
    }
    return result;
}

document.addEventListener("DOMContentLoaded", function() {
    document.getElementById("random10").textContent = generateRandomString(10);
    document.getElementById("random25").textContent = generateRandomString(25);
    document.getElementById("random50").textContent = generateRandomString(50);
    document.getElementById("random75").textContent = generateRandomString(75);
    document.getElementById("random100").textContent = generateRandomString(100);
});

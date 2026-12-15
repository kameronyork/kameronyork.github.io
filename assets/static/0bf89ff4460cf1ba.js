
  document.getElementById('searchBar').addEventListener('input', function() {
    const searchText = this.value.toLowerCase();
    const projects = document.querySelectorAll('.project-link');
    projects.forEach(project => {
      if (project.textContent.toLowerCase().includes(searchText)) {
        project.parentElement.style.display = '';
      } else {
        project.parentElement.style.display = 'none';
      }
    });
  });

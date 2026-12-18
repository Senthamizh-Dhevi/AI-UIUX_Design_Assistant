export const API_URL =
  import.meta.env.VITE_API_URL || "http://localhost:5000";

const generateDesign = async (projectData) => {
  const response = await fetch(
    `${API_URL}/api/generate-design`,
    {
      method: "POST",

      headers: {
        "Content-Type": "application/json",
      },

      body: JSON.stringify(projectData),
    }
  );

  const data = await response.json();

  if (!response.ok) {
    throw new Error(
      data.error || "Failed to generate design."
    );
  }

  return {
    ...data,

    platform: projectData.platform,

    audience: projectData.audience,

    designStyle:
      data.designSystem?.style ||
      projectData.style,
  };
};

export default generateDesign;
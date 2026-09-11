import { useState } from 'react';
import { getDeckFile, listDeckFiles } from '../../api.js';

export function useDeckFiles(deckId) {
  const [files, setFiles] = useState([]);
  const [selectedFile, setSelectedFile] = useState('');
  const [fileContent, setFileContent] = useState('');
  const [filesBusy, setFilesBusy] = useState(false);
  const [fileStatus, setFileStatus] = useState('');

  const openFiles = async () => {
    setFilesBusy(true);
    setFileStatus('');
    try {
      const next = await listDeckFiles(deckId);
      setFiles(next);
      if (next[0]) {
        const result = await getDeckFile(deckId, next[0].path);
        setSelectedFile(result.path);
        setFileContent(result.content);
      }
    } catch (error) {
      setFileStatus(error instanceof Error ? error.message : 'Could not load deck files.');
    } finally {
      setFilesBusy(false);
    }
  };

  return { files, setFiles, selectedFile, setSelectedFile, fileContent, setFileContent, filesBusy, setFilesBusy, fileStatus, setFileStatus, openFiles };
}

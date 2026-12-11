import React from 'react';
import { X } from 'lucide-react';
import { Button } from './button';
import { viewerImageUrl } from '@/utils/imageUrl';

interface ImageModalProps {
  isOpen: boolean;
  onClose: () => void;
  imageUrl: string;
  title?: string;
}

const ImageModal = ({ isOpen, onClose, imageUrl, title }: ImageModalProps) => {
  if (!isOpen) return null;

  // A screen-sized copy rather than the camera original (~6x smaller). The
  // original is one tap away for when the detail matters, e.g. a receipt.
  const displayUrl = viewerImageUrl(imageUrl) || imageUrl;
  const isResized = displayUrl !== imageUrl;

  const handleBackdropClick = (e: React.MouseEvent) => {
    if (e.target === e.currentTarget) {
      onClose();
    }
  };

  return (
    <div 
      className="fixed inset-0 bg-black bg-opacity-75 flex items-center justify-center z-50 p-4"
      onClick={handleBackdropClick}
    >
      <div className="relative max-w-4xl max-h-[90vh] w-full">
        {/* Close button */}
        <Button
          variant="ghost"
          size="sm"
          onClick={onClose}
          className="absolute top-4 right-4 z-10 bg-black bg-opacity-50 text-white hover:bg-opacity-75"
        >
          <X className="h-4 w-4" />
        </Button>
        
        {/* Title */}
        {title && (
          <div className="absolute top-4 left-4 z-10 bg-black bg-opacity-50 text-white px-3 py-1 rounded">
            <h3 className="text-sm font-medium">{title}</h3>
          </div>
        )}
        
        {/* Image */}
        <img
          src={displayUrl}
          alt={title || 'Image'}
          className="w-full h-full object-contain rounded-lg"
          style={{ maxHeight: '90vh' }}
          decoding="async"
        />
        {isResized && (
          <a
            href={imageUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="absolute bottom-4 right-4 z-10 rounded bg-black bg-opacity-50 px-3 py-1 text-xs text-white hover:bg-opacity-75"
          >
            Open full resolution
          </a>
        )}
      </div>
    </div>
  );
};

export default ImageModal;